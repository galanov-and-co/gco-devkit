package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"fmt"
	"hash/fnv"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
)

// migrationDBURL is the secret file holding the migration role's URL, under the secrets directory.
const migrationDBURL = "MIGRATION_DB_URL"

// lockTimeout is how long `up` waits for the session lock: the deployer's migration deadline
// (hub_deployer_migration_deadline, 10 min), past which the deployer ends the job anyway.
const lockTimeout = 10 * time.Minute

// lockPoll is how often a waiting `up` asks for the lock again.
const lockPoll = 5 * time.Second

// upArgs are `up`'s flags.
type upArgs struct {
	schemas string
	lockKey string
}

// parseUpArgs reads `--schemas a,b [--lock-key <key>]`; anything else is refused.
func parseUpArgs(args []string) (upArgs, error) {
	var parsed upArgs

	fs := flag.NewFlagSet("up", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.StringVar(&parsed.schemas, "schemas", "", "the schemas this job migrates, comma-separated")
	fs.StringVar(&parsed.lockKey, "lock-key", "", "the session lock's key (default postgres-migrate-<db>)")

	if err := fs.Parse(args); err != nil {
		return upArgs{}, fmt.Errorf("up: %w: up takes --schemas a,b [--lock-key <key>]", err)
	}

	if fs.NArg() > 0 {
		return upArgs{}, fmt.Errorf("up: unknown argument %q: up takes --schemas a,b [--lock-key <key>]", fs.Arg(0))
	}

	if parsed.schemas == "" {
		return upArgs{}, fmt.Errorf("up needs --schemas a,b: the schemas this job migrates")
	}

	if lockKeySet(args) && strings.TrimSpace(parsed.lockKey) == "" {
		return upArgs{}, fmt.Errorf("--lock-key needs a value: --lock-key <db>/<service>")
	}

	return parsed, nil
}

// lockKeySet reports whether args name --lock-key at all, so an empty value is refused rather than defaulted.
func lockKeySet(args []string) bool {
	for _, arg := range args {
		if arg == "--lock-key" || arg == "-lock-key" || strings.HasPrefix(arg, "--lock-key=") ||
			strings.HasPrefix(arg, "-lock-key=") {
			return true
		}
	}

	return false
}

// readMigrationURL reads the migration role's URL from its secret file. A missing or empty file is refused
// by its path: the job never falls back to another URL.
func readMigrationURL(secretsDir string) (string, error) {
	file := filepath.Join(secretsDir, migrationDBURL)

	raw, err := os.ReadFile(file) //nolint:gosec // the path is the fixed secret mount, not input
	if err != nil {
		return "", fmt.Errorf("%s could not be read (%w): mount the migration role's URL there", file, err)
	}

	url := strings.TrimSpace(string(raw))
	if url == "" {
		return "", fmt.Errorf("%s is empty: it must hold the migration role's URL", file)
	}

	return url, nil
}

// defaultLockKey is the key `up` locks on when no --lock-key is given: postgres-migrate-<db>, <db> the
// database the URL names, so every migrator of one database without a key queues on one lock.
func defaultLockKey(url string) (string, error) {
	cfg, err := pgx.ParseConfig(url)
	if err != nil {
		// pgx's parse error quotes no part of the URL, so the password stays out of the log.
		return "", fmt.Errorf("the migration role's URL is not a Postgres connection string")
	}

	if cfg.Database == "" {
		return "", fmt.Errorf("the migration role's URL names no database: the default lock key is postgres-migrate-<db>")
	}

	return "postgres-migrate-" + cfg.Database, nil
}

// lockID is the session lock's id: the 64-bit FNV-1a of the lock key.
func lockID(key string) int64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte(key))

	return int64(h.Sum64()) //nolint:gosec // Postgres advisory lock ids are signed; the bits are kept as they are
}

// migration is one `up` run: the database package, the schemas it applies and the lock it holds.
type migration struct {
	dbRoot  string
	schemas []string
	lockKey string
	out     io.Writer
}

// up applies each schema's migrations in name order, all under one session lock on one held connection,
// each schema's version table inside it (<schema>.goose_version). A schema with no migration yet is skipped.
func up(ctx context.Context, db *sql.DB, m migration) (retErr error) {
	locker, err := lock.NewPostgresSessionLocker(
		lock.WithLockID(lockID(m.lockKey)),
		lock.WithLockTimeout(uint64(lockPoll/time.Second), uint64(lockTimeout/lockPoll)),
	)
	if err != nil {
		return fmt.Errorf("session locker: %w", err)
	}

	conn, err := db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("connect: %w", err)
	}

	defer func() { retErr = errors.Join(retErr, conn.Close()) }()

	fmt.Fprintf(m.out, "waiting for lock %s\n", m.lockKey)

	if err := locker.SessionLock(ctx, conn); err != nil {
		return fmt.Errorf("lock %s not taken within %s: %w", m.lockKey, lockTimeout, err)
	}

	fmt.Fprintf(m.out, "lock taken %s\n", m.lockKey)

	defer func() {
		// The context may be cancelled by now; the unlock still runs, and closing the connection frees the lock
		// in any case.
		if err := locker.SessionUnlock(context.WithoutCancel(ctx), conn); err != nil {
			retErr = errors.Join(retErr, fmt.Errorf("unlock %s: %w", m.lockKey, err))
		}
	}()

	applied := 0

	for _, schema := range applyOrder(m.schemas) {
		n, err := upSchema(ctx, db, schema, m)
		if err != nil {
			return fmt.Errorf("Schema %s: %w", schema, err) //nolint:staticcheck // the message names the schema first, as the TypeScript runner's does
		}

		applied += n
	}

	if applied == 0 {
		fmt.Fprintln(m.out, "no migrations to apply")
	}

	return nil
}

// upSchema applies one schema's migrations and returns how many it applied.
func upSchema(ctx context.Context, db *sql.DB, schema string, m migration) (int, error) {
	has, err := hasMigrations(m.dbRoot, schema)
	if err != nil {
		return 0, err
	}

	if !has {
		fmt.Fprintf(m.out, "Schema %s: no migrations yet; skipped.\n", schema)

		return 0, nil
	}

	fmt.Fprintf(m.out, "Applying migrations for schema: %s\n", schema)

	provider, err := goose.NewProvider(goose.DialectPostgres, db, os.DirFS(filepath.Join(m.dbRoot, schema, "migrations")),
		goose.WithTableName(schema+".goose_version"),
		goose.WithDisableGlobalRegistry(true),
	)
	if err != nil {
		return 0, fmt.Errorf("goose: %w", err)
	}

	results, err := provider.Up(ctx)
	for _, result := range results {
		fmt.Fprintf(m.out, "%s: applied %s (%s)\n", schema, filepath.Base(result.Source.Path), result.Duration.Round(time.Millisecond))
	}

	if err != nil {
		return len(results), fmt.Errorf("goose up: %w", err)
	}

	return len(results), nil
}
