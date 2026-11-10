// Command migrate is the migration image's entrypoint for a GCO database package (`server/postgres/<db>`):
//
//	migrate up --schemas a,b [--lock-key <db>/<service>]
//
// It applies the named schemas' goose migrations in name order, the migration role's URL read from
// /run/secrets/MIGRATION_DB_URL, all under one Postgres session lock (goose's session locker, its id the
// 64-bit FNV-1a of the lock key, default postgres-migrate-<db>), so two overlapping runs of one service never
// migrate at once: the second waits, then applies nothing new. Run with the working directory set to the
// database package. The TypeScript `postgres-migrate up` stays for runs outside the image.
package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"syscall"

	_ "github.com/jackc/pgx/v5/stdlib" // the "pgx" database/sql driver
)

const usage = "Usage: migrate up --schemas a,b [--lock-key <key>]"

// env is where a run reads and writes: the database package, the secrets directory and its two streams.
type env struct {
	dbRoot     string
	secretsDir string
	stdout     io.Writer
	stderr     io.Writer
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := run(ctx, os.Args[1:], env{dbRoot: ".", secretsDir: "/run/secrets", stdout: os.Stdout, stderr: os.Stderr})

	stop()
	os.Exit(code)
}

// run runs one command and returns the process's exit code: 0 done, 1 failed, 2 a usage error (bad flags, a
// missing --schemas, an unknown argument, a malformed schema list).
func run(ctx context.Context, args []string, e env) int {
	if len(args) == 0 || args[0] != "up" {
		fmt.Fprintln(e.stderr, usage)

		return 2
	}

	if err := runUp(ctx, args[1:], e); err != nil {
		fmt.Fprintln(e.stderr, err)

		if errors.As(err, new(usageError)) {
			return 2
		}

		return 1
	}

	return 0
}

// runUp checks every argument and the secret before it opens the database.
func runUp(ctx context.Context, args []string, e env) (retErr error) {
	parsed, err := parseUpArgs(args)
	if err != nil {
		return err
	}

	schemas, err := selectSchemas(e.dbRoot, parsed.schemas)
	if err != nil {
		return err
	}

	url, err := readMigrationURL(e.secretsDir)
	if err != nil {
		return err
	}

	key := parsed.lockKey
	if key == "" {
		if key, err = defaultLockKey(url); err != nil {
			return err
		}
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		return fmt.Errorf("the migration role's URL could not be opened")
	}

	defer func() { retErr = errors.Join(retErr, db.Close()) }()

	return up(ctx, db, migration{dbRoot: e.dbRoot, schemas: schemas, lockKey: key, out: e.stdout})
}
