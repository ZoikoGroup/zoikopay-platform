package bootstrap

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/health"
)

// logBuffer is a race-safe log sink.
type logBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.String()
}

func testLogger() (*slog.Logger, *logBuffer) {
	b := &logBuffer{}
	return slog.New(slog.NewJSONHandler(b, nil)), b
}

func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestWorkersTickUntilShutdown(t *testing.T) {
	log, _ := testLogger()
	var ticks atomic.Int32
	set, err := prepareWorkers([]Worker{{Name: "w", Interval: 5 * time.Millisecond, Tick: func(context.Context) error {
		ticks.Add(1)
		return nil
	}}}, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	if ticks.Load() != 0 {
		t.Fatal("a worker ticked before start")
	}
	ctx, cancel := context.WithCancel(context.Background())
	set.start(ctx, log)
	eventually(t, "three ticks", func() bool { return ticks.Load() >= 3 })
	cancel()
	done := make(chan struct{})
	go func() { set.wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("workers did not stop after shutdown")
	}
	after := ticks.Load()
	time.Sleep(30 * time.Millisecond)
	if ticks.Load() != after {
		t.Error("a worker ticked after shutdown")
	}
}

func TestWorkerErrorsAndPanicsAreLoggedAndTheLoopGoesOn(t *testing.T) {
	log, out := testLogger()
	var n atomic.Int32
	set, err := prepareWorkers([]Worker{{Name: "flaky", Interval: 5 * time.Millisecond, Tick: func(context.Context) error {
		switch n.Add(1) {
		case 1:
			return errors.New("database unreachable")
		case 2:
			panic("bad state")
		}
		return nil
	}}}, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	set.start(ctx, log)
	eventually(t, "ticks after the panic", func() bool { return n.Load() >= 4 })
	cancel()
	set.wait()
	logs := out.String()
	for _, want := range []string{"worker tick failed", "database unreachable", "worker tick panicked", "bad state", `"worker":"flaky"`} {
		if !strings.Contains(logs, want) {
			t.Errorf("logs miss %q:\n%s", want, logs)
		}
	}
}

func TestWorkerTicksNeverOverlap(t *testing.T) {
	log, _ := testLogger()
	var running, most, ticks atomic.Int32
	set, err := prepareWorkers([]Worker{{Name: "slow", Interval: time.Millisecond, Tick: func(context.Context) error {
		now := running.Add(1)
		for {
			m := most.Load()
			if now <= m || most.CompareAndSwap(m, now) {
				break
			}
		}
		time.Sleep(10 * time.Millisecond) // ten intervals
		running.Add(-1)
		ticks.Add(1)
		return nil
	}}}, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	set.start(ctx, log)
	eventually(t, "several ticks", func() bool { return ticks.Load() >= 3 })
	cancel()
	set.wait()
	if most.Load() != 1 {
		t.Errorf("%d ticks ran at once; want 1", most.Load())
	}
}

func TestWorkerReadinessReportsAStall(t *testing.T) {
	var mu sync.Mutex
	clock := time.Date(2026, 12, 19, 12, 0, 0, 0, time.UTC)
	now := func() time.Time { mu.Lock(); defer mu.Unlock(); return clock }
	advance := func(d time.Duration) { mu.Lock(); clock = clock.Add(d); mu.Unlock() }

	set, err := prepareWorkers([]Worker{{Name: "dispatcher", Interval: time.Second, Tick: func(context.Context) error { return nil }}}, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(set.checks) != 1 || set.checks[0].Name != "worker:dispatcher" {
		t.Fatalf("checks = %+v", set.checks)
	}
	probe := set.checks[0].Probe
	if err := probe(context.Background()); err != nil {
		t.Errorf("fresh worker: %v", err)
	}
	advance(30 * time.Second) // the floor: max(3 x 1 s, 30 s)
	if err := probe(context.Background()); err != nil {
		t.Errorf("at the limit: %v", err)
	}
	advance(time.Second)
	if err := probe(context.Background()); !errors.Is(err, ErrWorkerStalled) {
		t.Errorf("past the limit: %v; want ErrWorkerStalled", err)
	}
}

func TestPrepareWorkersRefusesBadDefinitions(t *testing.T) {
	ok := func(context.Context) error { return nil }
	for name, ws := range map[string][]Worker{
		"no name":       {{Interval: time.Second, Tick: ok}},
		"zero interval": {{Name: "w", Tick: ok}},
		"no tick":       {{Name: "w", Interval: time.Second}},
		"duplicate":     {{Name: "w", Interval: time.Second, Tick: ok}, {Name: "w", Interval: time.Second, Tick: ok}},
	} {
		if _, err := prepareWorkers(ws, time.Now); !errors.Is(err, health.ErrConfig) {
			t.Errorf("%s: %v; want ErrConfig", name, err)
		}
	}
	if set, err := prepareWorkers(nil, time.Now); err != nil || len(set.checks) != 0 {
		t.Errorf("no workers: %v, %d checks", err, len(set.checks))
	}
}
