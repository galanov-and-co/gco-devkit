module github.com/galanov-and-co/create-gco-app-source-backend

go 1.26.10

require (
	github.com/caarlos0/env/v11 v11.4.1
	github.com/getkin/kin-openapi v0.149.0
	github.com/google/uuid v1.6.0
	github.com/jackc/pgx/v5 v5.10.0
	// Indirect: the graph otherwise resolves 1.20.1 (GO-2026-6865, fixed in 1.20.2).
	github.com/klauspost/compress v1.20.3
	// testcontainers-go 0.43.0 requires go-archive 0.2.0 (GO-2026-6253, fixed in 0.3.0). Drop this line once
	// testcontainers-go requires 0.3.0 or later itself (0.45.0 does).
	github.com/moby/go-archive v0.3.3
	github.com/oapi-codegen/runtime v1.4.2
	github.com/pressly/goose/v3 v3.27.2
	github.com/prometheus/client_golang v1.25.0
	github.com/stretchr/testify v1.11.1
	github.com/testcontainers/testcontainers-go v0.43.0
	github.com/testcontainers/testcontainers-go/modules/postgres v0.43.0
	go.opentelemetry.io/otel v1.45.0
	go.opentelemetry.io/otel/sdk v1.45.0
	go.opentelemetry.io/otel/trace v1.45.0
	// Indirect: the graph otherwise resolves 0.52.0 (GO-2026-6303, -6354, -6355, fixed by 0.56.0).
	golang.org/x/crypto v0.58.0
)
