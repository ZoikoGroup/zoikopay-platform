# ZoikoPay developer targets. Tools are pinned in tools/go.mod and run with
# `go tool`, so nothing needs installing globally beyond Go and Docker.

SHELL := /bin/bash
.SHELLFLAGS := -euo pipefail -c
.DEFAULT_GOAL := help

COMPOSE      := docker compose -f deploy/compose/compose.yaml
TOOL         := go tool -modfile=tools/go.mod
SPECTRAL_IMG := stoplight/spectral:6.15.0

ZP_PG_PORT           ?= 55432
ZP_MIGRATOR_PASSWORD ?= local-dev-only-migrator
ZP_MIGRATOR_DSN      ?= postgres://zp_migrator:$(ZP_MIGRATOR_PASSWORD)@localhost:$(ZP_PG_PORT)/zoikopay?sslmode=disable
ZP_VAULT_MIGRATOR_DSN ?= postgres://zp_migrator:$(ZP_MIGRATOR_PASSWORD)@localhost:$(ZP_PG_PORT)/zoikopay_vault?sslmode=disable
ZP_APP_PASSWORD      ?= local-dev-only-app

OPENAPI_SPECS := $(wildcard api/openapi/*.v1.yaml)

.PHONY: help
help: ## List targets
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN{FS=":.*?## "}{printf "  %-18s %s\n",$$1,$$2}'

## ---- local stack -----------------------------------------------------------

.PHONY: up
up: ## Start the local stack and wait until healthy
	$(COMPOSE) up -d --wait

.PHONY: down
down: ## Stop the local stack (keeps volumes; use `make nuke` to drop them)
	$(COMPOSE) down

.PHONY: nuke
nuke: ## Stop the local stack and delete its volumes (all local data)
	$(COMPOSE) down -v

.PHONY: ps
ps: ## Show local stack status
	$(COMPOSE) ps

.PHONY: sandbox-upgrade
sandbox-upgrade: ## Add new sandbox SQL files (backend/sql/sandbox) to existing onboarding/passkeys databases, keeping data
	$(COMPOSE) exec -T onboarding-db sh -s < deploy/compose/sandbox/upgrade.sh
	$(COMPOSE) exec -T passkeys-db sh -s < deploy/compose/sandbox/upgrade.sh

## ---- code generation -------------------------------------------------------

# sqlc refuses a config with no modules, so it runs only once sqlc.yaml lists one.
SQLC_HAS_MODULES := $(shell grep -qE '^[[:space:]]*-[[:space:]]*engine:' sqlc.yaml 2>/dev/null && echo yes)

.PHONY: gen
gen: ## Run sqlc and oapi-codegen
	@if [ -n "$(SQLC_HAS_MODULES)" ]; then echo "sqlc generate"; $(TOOL) sqlc generate; \
	  else echo "sqlc: sqlc.yaml lists no modules yet; skipped"; fi
	@for spec in $(OPENAPI_SPECS); do \
	  cfg="$${spec%.yaml}.codegen.yaml"; \
	  if [ -f "$$cfg" ]; then echo "oapi-codegen $$spec"; $(TOOL) oapi-codegen -config "$$cfg" "$$spec"; fi; \
	done

.PHONY: check-gen
check-gen: gen ## Fail if generated code is stale (CI; needs git)
	@if [ -n "$(SQLC_HAS_MODULES)" ]; then $(TOOL) sqlc diff; fi
	@git diff --exit-code -- . || { echo "generated code is stale: run 'make gen' and commit"; exit 1; }
	@test -z "$$(git status --porcelain --untracked-files=all)" || { git status --porcelain; echo "untracked generated files: run 'make gen' and commit"; exit 1; }

## ---- database --------------------------------------------------------------

.PHONY: migrate
migrate: ## Verify integrity, then apply pending migrations (as zp_migrator; ADR 0005)
	ZP_MIGRATOR_DSN="$(ZP_MIGRATOR_DSN)" go run ./cmd/migrate up -dir db/migrations

.PHONY: migrate-status
migrate-status: ## Show each migration file as applied, pending, CHANGED or MISSING FILE
	ZP_MIGRATOR_DSN="$(ZP_MIGRATOR_DSN)" go run ./cmd/migrate status -dir db/migrations

.PHONY: seed-local
seed-local: ## Local stack only: synthetic tenants, merchants, two owners and the merchant users' grants (as the provisioning role; Q39, Q40)
	$(COMPOSE) exec -T postgres \
	  psql -X -q -U postgres -d zoikopay -v ON_ERROR_STOP=1 -f - < scripts/seed-local.sql

.PHONY: e2e-auth
e2e-auth: ## Authentication end-to-end check from a CLEAN local stack (deletes local data; synthetic only). See docs/runbooks/local-auth-e2e.md
	bash scripts/e2e-auth.sh

.PHONY: webhook-kek
webhook-kek: ## Create the local webhook key-encryption key file (git-ignored, never printed, never overwritten; Q45)
	scripts/webhook-kek.sh

.PHONY: keycloak-email keycloak-email-test
keycloak-email: ## Put Keycloak's email on deploy/compose/.env (Gmail or Mailpit), keeping accounts
	node scripts/keycloak-email.mjs
keycloak-email-test: ## The same, then send a test verification email to the sender address
	node scripts/keycloak-email.mjs --test

.PHONY: migrate-verify
migrate-verify: ## Check migration files offline (names, order, expand-contract annotations)
	go run ./cmd/migrate verify -dir db/migrations

.PHONY: migrate-verify-vault
migrate-verify-vault: ## Check isolated vault migration files offline
	go run ./cmd/migrate verify -dir db/vault_migrations

.PHONY: migrate-vault
migrate-vault: ## Verify and apply isolated vault migrations against zoikopay_vault
	ZP_VAULT_MIGRATOR_DSN="$(ZP_VAULT_MIGRATOR_DSN)" go run ./cmd/migrate up -dir db/vault_migrations -dsn-env ZP_VAULT_MIGRATOR_DSN

.PHONY: migrate-status-vault
migrate-status-vault: ## Show isolated vault migration status
	ZP_VAULT_MIGRATOR_DSN="$(ZP_VAULT_MIGRATOR_DSN)" go run ./cmd/migrate status -dir db/vault_migrations -dsn-env ZP_VAULT_MIGRATOR_DSN

## ---- quality ---------------------------------------------------------------

.PHONY: build
build: ## Build all binaries into bin/
	go build -trimpath -o bin/ ./cmd/...

.PHONY: lint
lint: lint-go lint-openapi ## Run all linters

.PHONY: lint-go
lint-go: ## golangci-lint (includes integration-tagged files)
	$(TOOL) golangci-lint run ./...

.PHONY: lint-openapi
lint-openapi: ## Spectral lint of OpenAPI contracts (Docker)
	@if [ -z "$(OPENAPI_SPECS)" ]; then echo "lint-openapi: no OpenAPI specs yet (M2)"; else \
	  docker run --rm -v "$(CURDIR):/work:ro" -w /work $(SPECTRAL_IMG) lint --fail-severity=warn \
	    --ruleset api/openapi/.spectral.yaml $(OPENAPI_SPECS); fi

.PHONY: vuln
vuln: ## govulncheck
	$(TOOL) govulncheck ./...

.PHONY: test
test: migrate-verify migrate-verify-vault ## Unit tests with the race detector, plus offline migration checks (no Docker needed)
	go test -race -count=1 ./...

.PHONY: smoke
smoke: build ## Start all six binaries against the local stack, check /healthz, stop them
	scripts/smoke.sh

# `make run-<service>` runs one binary against the local stack, for example
# `make run-execution`. Services: gateway execution finance governance outbox-relay mockpsp.
run-%:
	scripts/local-env.sh $* go run ./cmd/$*

.PHONY: test-integration
test-integration: ## Integration tests (Testcontainers; needs Docker)
	go test -race -p=1 -count=1 -tags integration -timeout 15m ./...

.PHONY: tidy
tidy: ## go mod tidy for app and tools modules
	go mod tidy
	cd tools && go mod tidy
