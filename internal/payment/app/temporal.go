package app

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/worker"
	"go.temporal.io/sdk/workflow"

	"github.com/zoiko/zoikopay/internal/payment/domain"
	"github.com/zoiko/zoikopay/internal/payment/store"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// RecoveryTaskQueue is the Temporal task queue for BC-03 execution recovery and expiry sweeps.
const RecoveryTaskQueue = "zoikopay-payment-recovery"

// OperationInquirer queries the authoritative provider state for an unresolved
// attempt under its immutable provider_instruction_key (inquiry-first recovery).
type OperationInquirer interface {
	InquireOperation(ctx context.Context, tenant db.Tenant, operationID, providerInstructionKey, providerAccountID string) error
}

// RecoveryActivities holds Temporal activity implementations backed by Service and BC-04 Inquirer.
type RecoveryActivities struct {
	Svc               *Service
	Inquirer          OperationInquirer
	EscalationHorizon time.Duration
	BatchSize         int
}

// SweepSummary reports one sweep cycle's counts.
type SweepSummary struct {
	Inquired  int
	Escalated int
	Expired   int
}

// InquirePendingOperations queries due PENDING/UNKNOWN operations via BC-04 under
// their original provider_instruction_key before escalating any unresolved items.
func (a *RecoveryActivities) InquirePendingOperations(ctx context.Context) (SweepSummary, error) {
	var sum SweepSummary
	batch := a.BatchSize
	if batch <= 0 {
		batch = 50
	}
	horizon := a.EscalationHorizon
	if horizon <= 0 {
		horizon = 5 * time.Minute
	}

	// First inquire any due PENDING/UNKNOWN operations through BC-04 (inquiry-first).
	if a.Inquirer != nil {
		due, err := store.New(a.Svc.Pool).DueWork(ctx, store.DueWorkParams{
			Kind:      "OPERATION_RESOLUTION",
			DueBefore: a.Svc.now(),
			BatchSize: int32(batch),
		})
		if err != nil {
			return sum, fmt.Errorf("read due operations: %w", err)
		}
		for _, w := range due {
			tenant := db.Tenant{
				Environment:   w.Environment,
				CellID:        w.CellID,
				LegalEntityID: w.LegalEntityID,
				TenantID:      w.TenantID,
			}
			var opPub, instrKey, acct string
			var unresolved bool
			_ = db.InTenantTx(ctx, a.Svc.Pool, tenant, func(tx pgx.Tx) error {
				q := store.New(tx)
				op, err := q.GetOperation(ctx, w.RefID)
				if err != nil {
					return err
				}
				if !domain.Resolution(op.Resolution).Unresolved() {
					return nil
				}
				at, err := q.GetAttemptByOperation(ctx, op.OperationID)
				if err != nil {
					return err
				}
				opPub = op.PublicID
				instrKey = at.ProviderInstructionKey
				if at.ProviderAccountID != nil {
					acct = *at.ProviderAccountID
				}
				unresolved = true
				return nil
			})
			if unresolved && instrKey != "" {
				if err := a.Inquirer.InquireOperation(ctx, tenant, opPub, instrKey, acct); err == nil {
					sum.Inquired++
				}
			}
		}
	}

	esc, err := a.Svc.EscalateUnresolved(ctx, horizon, batch)
	if err != nil {
		return sum, err
	}
	sum.Escalated = esc.Cases

	exp, err := a.Svc.ExpireDue(ctx, batch)
	if err != nil {
		return sum, err
	}
	sum.Expired = exp.Changed
	return sum, nil
}

// RecoverOperationActivity inquiries a single unresolved operation by public ID.
func (a *RecoveryActivities) RecoverOperationActivity(ctx context.Context, tenant db.Tenant, operationPublicID string) error {
	if a.Inquirer == nil {
		return nil
	}
	instrKey, acct, _, err := a.Svc.LookupOperationInstruction(ctx, tenant, operationPublicID)
	if err != nil {
		return err
	}
	if instrKey == "" {
		return nil
	}
	return a.Inquirer.InquireOperation(ctx, tenant, operationPublicID, instrKey, acct)
}

// OperationRecoveryInput identifies one unresolved operation to recover via Temporal.
type OperationRecoveryInput struct {
	Tenant      db.Tenant
	OperationID string
	Delay       time.Duration
}

// OperationRecoveryWorkflow executes inquiry-first recovery with exponential backoff.
func OperationRecoveryWorkflow(ctx workflow.Context, in OperationRecoveryInput) error {
	if in.Delay > 0 {
		if err := workflow.Sleep(ctx, in.Delay); err != nil {
			return err
		}
	}
	ao := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    2 * time.Second,
			BackoffCoefficient: 2.0,
			MaximumInterval:    time.Minute,
			MaximumAttempts:    5,
		},
	}
	actCtx := workflow.WithActivityOptions(ctx, ao)
	var act *RecoveryActivities
	return workflow.ExecuteActivity(actCtx, act.RecoverOperationActivity, in.Tenant, in.OperationID).Get(ctx, nil)
}

// RecoverySweepWorkflow runs one periodic recovery + expiry sweep.
func RecoverySweepWorkflow(ctx workflow.Context) (SweepSummary, error) {
	ao := workflow.ActivityOptions{
		StartToCloseTimeout: time.Minute,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval: 5 * time.Second,
			MaximumAttempts: 3,
		},
	}
	actCtx := workflow.WithActivityOptions(ctx, ao)
	var act *RecoveryActivities
	var out SweepSummary
	err := workflow.ExecuteActivity(actCtx, act.InquirePendingOperations).Get(ctx, &out)
	return out, err
}

// RegisterRecoveryWorker registers the BC-03 Temporal recovery workflows & activities on tc.
func RegisterRecoveryWorker(tc client.Client, act *RecoveryActivities) worker.Worker {
	w := worker.New(tc, RecoveryTaskQueue, worker.Options{})
	w.RegisterWorkflow(OperationRecoveryWorkflow)
	w.RegisterWorkflow(RecoverySweepWorkflow)
	w.RegisterActivityWithOptions(act.InquirePendingOperations, activity.RegisterOptions{Name: "InquirePendingOperations"})
	w.RegisterActivityWithOptions(act.RecoverOperationActivity, activity.RegisterOptions{Name: "RecoverOperationActivity"})
	return w
}

// RunRecoveryLoop starts the Temporal worker and triggers periodic sweeps until ctx is canceled.
func RunRecoveryLoop(ctx context.Context, tc client.Client, svc *Service, inq OperationInquirer, interval time.Duration, log *slog.Logger) error {
	act := &RecoveryActivities{
		Svc:               svc,
		Inquirer:          inq,
		EscalationHorizon: 5 * time.Minute,
		BatchSize:         50,
	}
	if tc != nil {
		w := RegisterRecoveryWorker(tc, act)
		if err := w.Start(); err != nil {
			return fmt.Errorf("start temporal recovery worker: %w", err)
		}
		defer w.Stop()
	}
	if interval <= 0 {
		interval = 15 * time.Second
	}
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-t.C:
			sum, err := act.InquirePendingOperations(ctx)
			if err != nil && log != nil {
				log.Warn("payment recovery sweep error", "error", err)
			} else if log != nil && (sum.Inquired > 0 || sum.Escalated > 0 || sum.Expired > 0) {
				log.Info("payment recovery sweep completed", "inquired", sum.Inquired, "escalated", sum.Escalated, "expired", sum.Expired)
			}
		}
	}
}
