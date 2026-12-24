package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
)

// Idempotency errors (04-08 §8.1).
var (
	// ErrInProgress: the same key is still being processed.
	ErrInProgress = errors.New("idempotency key is in progress")
	// ErrKeyReuse: the key was used with a different request.
	ErrKeyReuse = errors.New("idempotency key was used with a different request")
)

// Command makes one mutating call idempotent (04-08): its key is reserved in
// the same tenant transaction as the change, and completed there with the
// response status and the resource the change made, so a retry replays it.
// Every scope field comes from the verified caller and the route, never from
// the request body. Attach it with WithCommand.
type Command struct {
	Key         idempotency.Key
	ClientID    string // the access token's issuer
	PrincipalID string // issuer and subject
	MerchantID  string
	Route       string // route template, e.g. /v1/merchants/{merchant_id}/webhook_endpoints
	Kind        string // e.g. webhook_endpoint.create
	PathParams  map[string]string
	Body        map[string]any // the validated request body
	Status      int            // the first success's HTTP status

	resource string // set by the use case inside its transaction
}

type commandKey struct{}

// WithCommand returns ctx carrying c for the next mutating call.
func WithCommand(ctx context.Context, c *Command) context.Context {
	return context.WithValue(ctx, commandKey{}, c)
}

func commandFrom(ctx context.Context) *Command {
	c, _ := ctx.Value(commandKey{}).(*Command)
	return c
}

// produced records the resource a command made (a we_, kid_ or dlv_ ID, or
// a bulk result), so a replay can answer with it.
func produced(ctx context.Context, resource string) {
	if c := commandFrom(ctx); c != nil {
		c.resource = resource
	}
}

// Replayed is returned instead of repeating a command whose key already
// completed: the caller answers with the recorded status and resource.
type Replayed struct {
	Status     int
	ResourceID string
}

func (r *Replayed) Error() string {
	return fmt.Sprintf("idempotent replay (status %d)", r.Status)
}

var registry = idempotency.Registry{Schema: "notify"}

// tenantTx runs fn in the tenant's transaction. With a command in ctx, the
// key is reserved first and completed after fn, in the same transaction, so
// a failed change leaves the key free and a committed one is replayed.
func (s *Service) tenantTx(ctx context.Context, scope db.Tenant, fn func(pgx.Tx) error) error {
	c := commandFrom(ctx)
	return db.InTenantTx(ctx, s.pool, scope, func(tx pgx.Tx) error {
		if c == nil {
			return fn(tx)
		}
		fp, err := idempotency.Fingerprint(idempotency.Input{
			OperationKind: c.Kind, Method: http.MethodPost, Route: c.Route, PathParams: c.PathParams, Body: c.Body,
		})
		if err != nil {
			return fmt.Errorf("%w: request fingerprint: %w", ErrInvalidInput, err)
		}
		reg := registry
		reg.Now = s.now
		r, err := reg.Reserve(ctx, tx, idempotency.Scope{
			Environment: scope.Environment, CellID: scope.CellID, LegalEntityID: scope.LegalEntityID,
			TenantID: scope.TenantID, MerchantID: c.MerchantID, ClientID: c.ClientID, PrincipalID: c.PrincipalID,
			APIMajor: 1, Method: http.MethodPost, RouteTemplate: c.Route, OperationKind: c.Kind,
		}, c.Key, fp, s.ids.NewInternal())
		if err != nil {
			return err
		}
		switch r.Outcome {
		case idempotency.Replay:
			return &Replayed{Status: r.ResponseStatus, ResourceID: r.ResourceID}
		case idempotency.InProgress:
			return ErrInProgress
		case idempotency.Mismatch:
			return ErrKeyReuse
		}
		if err := fn(tx); err != nil {
			return err
		}
		if c.resource == "" {
			return fmt.Errorf("command %s recorded no resource", c.Kind)
		}
		return reg.Complete(ctx, tx, r.OperationID, c.Status, c.resource)
	})
}
