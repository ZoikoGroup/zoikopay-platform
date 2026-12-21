package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/notify/app"
	"github.com/zoiko/zoikopay/internal/platform/db"
)

// fakePool satisfies db.Beginner; the unit tests never reach the database.
type fakePool struct{ db.Beginner }

func writeKey(t *testing.T, contents string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "webhook-kek.key")
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func syntheticKey() string { return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)) }

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestWebhookWorkersOffByDefault(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	for _, v := range []string{"", "off"} {
		ws, err := webhookWorkers(log, nil, env(map[string]string{envWebhooks: v, envEnvironment: "LIVE"}))
		if err != nil || ws != nil {
			t.Fatalf("%s=%q: got %v, %v; want no workers and no error", envWebhooks, v, ws, err)
		}
	}
}

func TestWebhookWorkersRefusals(t *testing.T) {
	key := writeKey(t, syntheticKey())
	good := map[string]string{envWebhooks: "on", envEnvironment: "TEST", envKEKFile: key, envKEKID: "local-1"}
	with := func(k, v string) map[string]string {
		m := map[string]string{}
		for a, b := range good {
			m[a] = b
		}
		if v == "<unset>" {
			delete(m, k)
		} else {
			m[k] = v
		}
		return m
	}
	cases := []struct {
		name string
		env  map[string]string
		want error
		says string
	}{
		{"unknown switch", with(envWebhooks, "yes"), errWebhookConfig, "on or off"},
		{"LIVE", with(envEnvironment, "LIVE"), errWebhookConfig, "TEST only"},
		{"no environment", with(envEnvironment, "<unset>"), errWebhookConfig, "TEST only"},
		{"no key file", with(envKEKFile, "<unset>"), errWebhookConfig, envKEKFile},
		{"no key ID", with(envKEKID, "<unset>"), errWebhookConfig, envKEKID},
		{"missing key file", with(envKEKFile, filepath.Join(t.TempDir(), "absent.key")), app.ErrKEK, "read key file"},
		{"short key", with(envKEKFile, writeKey(t, base64.StdEncoding.EncodeToString([]byte("short")))), app.ErrKEK, "32 bytes"},
		{"bad key ID", with(envKEKID, "Not Valid"), app.ErrKEK, "KEK ID"},
		{"bad tick", with(envTick, "-1s"), errWebhookConfig, envTick},
		{"bad dispatcher setting", with(app.EnvBatch, "0"), app.ErrConfig, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var logs bytes.Buffer
			ws, err := webhookWorkers(slog.New(slog.NewTextHandler(&logs, nil)), fakePool{}, env(c.env))
			if !errors.Is(err, c.want) || ws != nil {
				t.Fatalf("got %v, %v; want %v", ws, err, c.want)
			}
			if !strings.Contains(err.Error(), c.says) {
				t.Fatalf("error %q does not say %q", err, c.says)
			}
			if strings.Contains(err.Error()+logs.String(), syntheticKey()) {
				t.Fatal("the key file's contents leaked")
			}
		})
	}
	t.Run("no pool", func(t *testing.T) {
		if _, err := webhookWorkers(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, env(good)); !errors.Is(err, errWebhookConfig) {
			t.Fatalf("got %v", err)
		}
	})
}

func TestWebhookWorkersOn(t *testing.T) {
	var logs bytes.Buffer
	m := map[string]string{envWebhooks: "on", envEnvironment: "TEST", envKEKFile: writeKey(t, syntheticKey()), envKEKID: "local-1", envTick: "250ms"}
	ws, err := webhookWorkers(slog.New(slog.NewTextHandler(&logs, nil)), fakePool{}, env(m))
	if err != nil {
		t.Fatal(err)
	}
	if len(ws) != 2 || ws[0].Name != "webhook-dispatcher" || ws[1].Name != "webhook-intake" || ws[0].Interval.String() != "250ms" || ws[1].Tick == nil {
		t.Fatalf("workers = %+v", ws)
	}
	if !strings.Contains(logs.String(), "webhook dispatcher on") || strings.Contains(logs.String(), syntheticKey()) {
		t.Fatalf("log = %s", logs.String())
	}
}
