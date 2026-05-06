.PHONY: fmt fmt-check lint test test-unit test-cover build dev \
       migrate-up migrate-down migrate-new migrate-status \
       docker-build quality openapi-codegen openapi-codegen-check sqlc-gen

# Auto-discover modules with migrations
MODULES := $(notdir $(wildcard modules/*/data/migrations))

# Database URL for migrations (override via environment)
DB_URL ?= postgres://localhost:5432/api?sslmode=disable

# --- Quality Gates ---

quality: fmt-check lint openapi-codegen-check test-cover build ## Run all quality gates

# --- Code Generation ---

openapi-codegen: ## Run OpenAPI code generation (oapi-codegen)
	oapi-codegen -config oapi-codegen.yaml ../../packages/openapi/dist/server.yaml
	cp ../../packages/openapi/dist/server.yaml pkg/api/spec.gen.yaml

sqlc-gen: ## Run sqlc code generation only
	sqlc generate

openapi-codegen-check: ## Verify generated code is up to date
	# TODO: extend diff to include sqlc output directories when sqlc blocks are added.
	@rm -rf /tmp/api-gen-check && mkdir -p /tmp/api-gen-check
	@cp -r pkg/api /tmp/api-gen-check/api 2>/dev/null || true
	@$(MAKE) openapi-codegen --no-print-directory 2>/dev/null
	@if ! diff -rq pkg/api /tmp/api-gen-check/api >/dev/null 2>&1; then \
		echo "generated code is out of date — run 'make openapi-codegen'"; \
		rm -rf /tmp/api-gen-check; \
		exit 1; \
	fi
	@rm -rf /tmp/api-gen-check
	@echo "generated code is up to date"

# --- Formatting ---

fmt: ## Format code with gofmt and goimports
	gofmt -w .
	goimports -w .

fmt-check: ## Check formatting (fails if unformatted)
	@test -z "$$(gofmt -l .)" || (echo "gofmt: unformatted files:" && gofmt -l . && exit 1)
	@test -z "$$(goimports -l .)" || (echo "goimports: unformatted files:" && goimports -l . && exit 1)

# --- Linting ---

lint: ## Run golangci-lint
	golangci-lint run --config .golangci.yml

# --- Testing ---

test: ## Run all tests (unit only, no integration tag)
	go test -race ./...

test-unit: test ## Run unit tests only (alias for test)

# Packages included in coverage measurement.
# Excludes: generated code (pkg/api), test infra (pkg/testutil),
# connection infra (pkg/database), composition root (cmd).
COVER_PKGS := $(shell go list ./... | grep -vE '/pkg/api$$|/pkg/testutil$$|/pkg/database$$|/cmd$$' | paste -sd ',' -)
TEST_PKGS := $(shell go list ./... | grep -vE '/cmd$$|/pkg/api$$|/pkg/testutil$$|/pkg/database$$')

test-cover: ## Run all tests with coverage (includes integration tests)
	go test -race -tags=integration -coverprofile=coverage.out -coverpkg=$(COVER_PKGS) $(TEST_PKGS)
	@go tool cover -func=coverage.out | grep total | awk '{print $$3}' | \
		awk -F. '{if ($$1 < 90) { print "Coverage " $$0 " is below 90%"; exit 1 } }'

# --- Build ---

build: ## Build the binary
	go build -o bin/api ./cmd/...

dev: ## Run the application in development mode
	go run ./cmd/main.go

# --- Migrations ---

migrate-up: ## Run all module migrations up
	@for mod in $(MODULES); do \
		echo "Migrating $$mod..."; \
		goose -dir modules/$$mod/data/migrations \
		      -table $$mod.goose_version \
		      postgres "$(DB_URL)" up; \
	done

migrate-down: ## Roll back one migration for each module
	@for mod in $(MODULES); do \
		echo "Rolling back $$mod..."; \
		goose -dir modules/$$mod/data/migrations \
		      -table $$mod.goose_version \
		      postgres "$(DB_URL)" down; \
	done

migrate-new: ## Create a new migration (usage: make migrate-new MOD=users NAME=create_users)
	goose -dir modules/$(MOD)/data/migrations -s create $(NAME) sql

migrate-status: ## Show migration status for all modules
	@for mod in $(MODULES); do \
		echo "=== $$mod ==="; \
		goose -dir modules/$$mod/data/migrations \
		      -table $$mod.goose_version \
		      postgres "$(DB_URL)" status; \
	done

# --- Docker ---

docker-build: ## Build Docker image
	docker build -t api .
