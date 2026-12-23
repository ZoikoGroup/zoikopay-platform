package dbtest

import (
	"context"
	"fmt"
	"net/url"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

const vaultDatabase = "zoikopay_vault"

// StartVault launches a physically isolated PostgreSQL 18 container for BC-06 Vault
// integration tests (separate container + zoikopay_vault DB + zp_vault role only).
func StartVault(t testing.TB) *Instance {
	t.Helper()
	ctx := context.Background()

	root := RepoRoot(t)
	s1 := filepath.Join(root, "deploy", "compose", "postgres", "init", "01-roles.sql")
	s2 := filepath.Join(root, "deploy", "compose", "postgres", "init", "02-vault-db.sql")

	ctr, err := postgres.Run(ctx, Image,
		postgres.WithDatabase(database),
		postgres.WithUsername("postgres"),
		postgres.WithPassword(superPassword),
		postgres.WithInitScripts(s1, s2),
		testcontainers.WithEnv(map[string]string{
			"ZP_MIGRATOR_PASSWORD": migratorPassword,
			"ZP_APP_PASSWORD":      appPassword,
		}),
		postgres.BasicWaitStrategies(),
	)
	testcontainers.CleanupContainer(t, ctr)
	if err != nil {
		t.Fatalf("start vault postgres: %v", err)
	}
	host, err := ctr.Host(ctx)
	if err != nil {
		t.Fatalf("vault container host: %v", err)
	}
	port, err := ctr.MappedPort(ctx, "5432/tcp")
	if err != nil {
		t.Fatalf("vault container port: %v", err)
	}
	return &Instance{host: host, port: port.Port()}
}

// VaultDSN returns a connection string targeting zoikopay_vault on this test instance.
func (i *Instance) VaultDSN(role string) string {
	pw := appPassword
	switch role {
	case "postgres":
		pw = superPassword
	case "zp_migrator":
		pw = migratorPassword
	}
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(role, pw),
		Host:     fmt.Sprintf("%s:%s", i.host, i.port),
		Path:     vaultDatabase,
		RawQuery: "sslmode=disable",
	}
	return u.String()
}

// VaultPool opens a pgx pool to zoikopay_vault and registers Close on t.
func (i *Instance) VaultPool(t testing.TB, role string) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), i.VaultDSN(role))
	if err != nil {
		t.Fatalf("open vault pool %s: %v", role, err)
	}
	t.Cleanup(pool.Close)
	return pool
}
