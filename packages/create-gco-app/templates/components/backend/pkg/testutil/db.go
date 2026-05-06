//go:build integration

// Package testutil provides test helpers including Testcontainers-based database setup.
package testutil

import (
	"context"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
	"github.com/testcontainers/testcontainers-go/wait"
)

// NewTestDB starts a Postgres container via Testcontainers, runs all module migrations,
// and returns a connection pool. The container is terminated when the test completes.
func NewTestDB(t *testing.T) *pgxpool.Pool {
	t.Helper()

	ctx := context.Background()

	container, err := postgres.Run(ctx, "postgres:17",
		postgres.WithDatabase("test"),
		testcontainers.WithWaitStrategy(
			wait.ForListeningPort("5432/tcp"),
		),
	)
	require.NoError(t, err)

	t.Cleanup(func() {
		if termErr := container.Terminate(ctx); termErr != nil {
			t.Logf("failed to terminate container: %v", termErr)
		}
	})

	connStr, err := container.ConnectionString(ctx, "sslmode=disable")
	require.NoError(t, err)

	pool, err := pgxpool.New(ctx, connStr)
	require.NoError(t, err)

	t.Cleanup(func() { pool.Close() })

	runMigrations(t, pool)

	return pool
}

// runMigrations discovers all module migration directories and runs goose up for each.
func runMigrations(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	db := stdlib.OpenDBFromPool(pool)

	modulesDir := filepath.Join(findProjectRoot(t), "modules")

	entries, err := os.ReadDir(modulesDir)
	if err != nil {
		// No modules directory yet — nothing to migrate.
		return
	}

	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}

		migrationsDir := filepath.Join(modulesDir, entry.Name(), "data", "migrations")
		if _, statErr := os.Stat(migrationsDir); os.IsNotExist(statErr) {
			continue
		}

		runModuleMigrations(t, db, entry.Name(), migrationsDir)
	}
}

func runModuleMigrations(t *testing.T, db *sql.DB, moduleName, migrationsDir string) {
	t.Helper()

	goose.SetTableName(fmt.Sprintf("%s.goose_version", moduleName))

	if err := goose.Up(db, migrationsDir); err != nil {
		t.Fatalf("migrate %s: %v", moduleName, err)
	}
}

// findProjectRoot walks up from the current working directory to find the project root
// (directory containing go.mod).
func findProjectRoot(t *testing.T) string {
	t.Helper()

	dir, err := os.Getwd()
	require.NoError(t, err)

	for {
		if _, statErr := os.Stat(filepath.Join(dir, "go.mod")); statErr == nil {
			return dir
		}

		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("could not find project root (no go.mod found)")
		}

		dir = parent
	}
}
