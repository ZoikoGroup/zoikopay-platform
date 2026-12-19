package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/health"
)

// Worker is a background loop a binary runs beside its HTTP listener, such as
// a dispatcher or a relay. Tick runs once per Interval, never twice at the
// same time. A tick's error or panic is logged and the loop goes on; the
// worker stops when the service shuts down.
type Worker struct {
	Name     string
	Interval time.Duration
	Tick     func(ctx context.Context) error
}

// ErrWorkerStalled is reported by a worker's readiness check when its loop has
// not finished a tick for too long.
var ErrWorkerStalled = errors.New("worker stalled")

// stallAfter is how long without a finished tick makes a worker not ready.
func stallAfter(interval time.Duration) time.Duration { return max(3*interval, 30*time.Second) }

// workerSet holds prepared workers, their readiness checks and their loops.
type workerSet struct {
	wg     sync.WaitGroup
	checks []health.Check
	loops  []func(ctx context.Context, log *slog.Logger)
}

// prepareWorkers checks the workers and builds their readiness checks. Nothing
// runs until start.
func prepareWorkers(workers []Worker, now func() time.Time) (*workerSet, error) {
	set := &workerSet{}
	seen := map[string]bool{}
	for _, w := range workers {
		if w.Name == "" || w.Interval <= 0 || w.Tick == nil {
			return nil, fmt.Errorf("%w: worker %q needs a name, a positive interval and a tick", health.ErrConfig, w.Name)
		}
		if seen[w.Name] {
			return nil, fmt.Errorf("%w: two workers named %q", health.ErrConfig, w.Name)
		}
		seen[w.Name] = true
	}
	for _, w := range workers {
		last := &atomic.Int64{} // unix nanos of the last finished tick (or of start)
		last.Store(now().UnixNano())
		limit := stallAfter(w.Interval)
		set.checks = append(set.checks, health.Check{Name: "worker:" + w.Name, Probe: func(context.Context) error {
			if idle := now().Sub(time.Unix(0, last.Load())); idle > limit {
				return fmt.Errorf("%w: %s has not finished a tick for %s", ErrWorkerStalled, w.Name, idle.Truncate(time.Second))
			}
			return nil
		}})
		set.loops = append(set.loops, func(ctx context.Context, log *slog.Logger) {
			wlog := log.With("worker", w.Name)
			wlog.Info("worker started", "interval", w.Interval.String())
			last.Store(now().UnixNano())
			t := time.NewTicker(w.Interval)
			defer t.Stop()
			for {
				tick(ctx, wlog, w)
				last.Store(now().UnixNano())
				select {
				case <-ctx.Done():
					wlog.Info("worker stopped")
					return
				case <-t.C:
				}
			}
		})
	}
	return set, nil
}

// start runs every loop until ctx ends.
func (s *workerSet) start(ctx context.Context, log *slog.Logger) {
	for _, loop := range s.loops {
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			loop(ctx, log)
		}()
	}
}

// tick runs one tick, turning a panic into a logged error.
func tick(ctx context.Context, log *slog.Logger, w Worker) {
	if ctx.Err() != nil {
		return
	}
	defer func() {
		if r := recover(); r != nil {
			log.Error("worker tick panicked", "panic", fmt.Sprint(r))
		}
	}()
	if err := w.Tick(ctx); err != nil && ctx.Err() == nil {
		log.Warn("worker tick failed", "error", err)
	}
}

// wait blocks until every loop has returned.
func (s *workerSet) wait() { s.wg.Wait() }
