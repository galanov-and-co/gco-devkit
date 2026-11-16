//go:build integration

package main

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

// holdSeconds is how long the holding migration keeps the lock: past one lock poll, so the waiter asks twice.
const holdSeconds = 7

// pgURL starts one Postgres container for the test and returns its URL for database dbName.
func pgURL(t *testing.T, dbName string) string {
	t.Helper()

	ctx := t.Context()

	container, err := postgres.Run(ctx, "postgres:17-alpine",
		postgres.WithDatabase(dbName),
		postgres.WithUsername("migrator"),
		postgres.WithPassword("migrator-s3cret-pw"),
		// The entrypoint restarts the server after initialising it; wait for the second ready line.
		postgres.BasicWaitStrategies(),
	)
	require.NoError(t, err)

	t.Cleanup(func() {
		if err := container.Terminate(context.WithoutCancel(ctx)); err != nil {
			t.Logf("terminate the Postgres container: %v", err)
		}
	})

	connStr, err := container.ConnectionString(ctx, "sslmode=disable")
	require.NoError(t, err)

	return connStr
}

// exec runs SQL on the database at url.
func exec(t *testing.T, dbURL, statement string) {
	t.Helper()

	db, err := sql.Open("pgx", dbURL)
	require.NoError(t, err)

	defer db.Close()

	_, err = db.ExecContext(t.Context(), statement)
	require.NoError(t, err)
}

// line is one line a run printed, and when.
type line struct {
	text string
	at   time.Time
}

// lineLog is a writer that keeps each line with the time it was written, safe to read while it is written.
type lineLog struct {
	mu      sync.Mutex
	pending bytes.Buffer
	lines   []line
}

func (l *lineLog) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	l.pending.Write(p)

	for {
		text, err := l.pending.ReadString('\n')
		if err != nil {
			l.pending.WriteString(text)

			return len(p), nil
		}

		l.lines = append(l.lines, line{text: strings.TrimSuffix(text, "\n"), at: time.Now()})
	}
}

// find returns the first line equal to text, and whether there is one.
func (l *lineLog) find(text string) (line, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()

	for _, ln := range l.lines {
		if ln.text == text {
			return ln, true
		}
	}

	return line{}, false
}

func (l *lineLog) texts() []string {
	l.mu.Lock()
	defer l.mu.Unlock()

	out := make([]string, 0, len(l.lines))
	for _, ln := range l.lines {
		out = append(out, ln.text)
	}

	return out
}

// result is one finished run: its exit code, its stdout lines and stderr, and when it returned.
type result struct {
	code   int
	out    *lineLog
	stderr string
	ended  time.Time
}

// start runs `migrate up args…` in the background with the URL mounted as its secret, as the image runs it.
func start(t *testing.T, dbRoot, dbURL string, args ...string) (out *lineLog, done <-chan result) {
	t.Helper()

	secrets := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(secrets, "MIGRATION_DB_URL"), []byte(dbURL+"\n"), 0o600))

	out = &lineLog{}
	finished := make(chan result, 1)

	go func() {
		var stderr bytes.Buffer

		code := run(t.Context(), append([]string{"up"}, args...),
			env{dbRoot: dbRoot, secretsDir: secrets, stdout: out, stderr: &stderr})
		finished <- result{code: code, out: out, stderr: stderr.String(), ended: time.Now()}
	}()

	return out, finished
}

// waitFor waits until out holds text, failing the test after timeout.
func waitFor(t *testing.T, out *lineLog, text string, timeout time.Duration) {
	t.Helper()

	require.Eventually(t, func() bool {
		_, ok := out.find(text)

		return ok
	}, timeout, 50*time.Millisecond, "waiting for %q; lines so far: %v", text, out.texts())
}

// finish waits for a run to end and requires it to succeed.
func finish(t *testing.T, done <-chan result) result {
	t.Helper()

	select {
	case r := <-done:
		require.Equal(t, 0, r.code, "stderr: %s\nstdout: %v", r.stderr, r.out.texts())

		return r
	case <-time.After(2 * time.Minute):
		t.Fatal("migrate up did not end within 2 minutes")

		return result{}
	}
}

// holdingPackage makes a database package whose schema's one migration creates a table, then holds the
// session for holdSeconds, so a run applying it keeps the lock that long.
func holdingPackage(t *testing.T, schemas ...string) string {
	t.Helper()

	root := t.TempDir()
	for _, schema := range schemas {
		schemaDir(t, root, schema, map[string]string{
			"20260101000000_" + schema + "__hold.sql": fmt.Sprintf(
				"-- +goose Up\nCREATE TABLE %s.held (id integer PRIMARY KEY);\nSELECT pg_sleep(%d);\n\n"+
					"-- +goose Down\nDROP TABLE %s.held;\n", schema, holdSeconds, schema),
		})
	}

	return root
}

// TestSessionLockQueues: two overlapping runs of one service with one lock key never migrate at once. The
// second prints `waiting for lock`, takes the lock only after the first has ended, and applies nothing.
func TestSessionLockQueues(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA main")

	root := holdingPackage(t, "main")
	const key = "app/web"

	first, firstDone := start(t, root, dbURL, "--schemas", "main", "--lock-key", key)
	waitFor(t, first, "lock taken "+key, time.Minute)
	waitFor(t, first, "Applying migrations for schema: main", time.Minute)

	second, secondDone := start(t, root, dbURL, "--schemas", "main", "--lock-key", key)
	waitFor(t, second, "waiting for lock "+key, time.Minute)

	firstResult := finish(t, firstDone)
	assert.Equal(t, []string{
		"waiting for lock " + key,
		"lock taken " + key,
		"Applying migrations for schema: main",
	}, firstResult.out.texts()[:3])
	assert.Regexp(t, `^main: applied 20260101000000_main__hold\.sql \(`, firstResult.out.texts()[3])

	secondResult := finish(t, secondDone)
	taken, ok := secondResult.out.find("lock taken " + key)
	require.True(t, ok, "the second run took the lock: %v", secondResult.out.texts())
	assert.False(t, taken.at.Before(firstResult.ended), "the second run took the lock before the first ended")
	assert.Equal(t, []string{
		"waiting for lock " + key,
		"lock taken " + key,
		"Applying migrations for schema: main",
		"no migrations to apply",
	}, secondResult.out.texts())
}

// TestTwoKeysRunAtOnce: two lock keys are two locks, so two services migrate at the same time.
func TestTwoKeysRunAtOnce(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA web; CREATE SCHEMA worker")

	root := holdingPackage(t, "web", "worker")

	web, webDone := start(t, root, dbURL, "--schemas", "web", "--lock-key", "app/web")
	waitFor(t, web, "lock taken app/web", time.Minute)

	worker, workerDone := start(t, root, dbURL, "--schemas", "worker", "--lock-key", "app/worker")
	// Well inside the first run's hold: the worker never waited on the web's lock.
	waitFor(t, worker, "lock taken app/worker", (holdSeconds-2)*time.Second)

	webResult := finish(t, webDone)
	workerResult := finish(t, workerDone)

	workerTaken, _ := workerResult.out.find("lock taken app/worker")
	assert.True(t, workerTaken.at.Before(webResult.ended), "the two keys' runs overlapped")
	assert.Contains(t, workerResult.out.texts(), "Applying migrations for schema: worker")
}

// TestDefaultLockKey: with no --lock-key, a run locks on postgres-migrate-<db>, <db> the database the URL
// names, not the service's name, and so queues behind another keyless run of that database.
func TestDefaultLockKey(t *testing.T) {
	dbURL := pgURL(t, "app_stub_dev")
	exec(t, dbURL, "CREATE SCHEMA app_stub")

	root := holdingPackage(t, "app_stub")
	const key = "postgres-migrate-app_stub_dev"

	first, firstDone := start(t, root, dbURL, "--schemas", "app_stub")
	waitFor(t, first, "lock taken "+key, time.Minute)

	second, secondDone := start(t, root, dbURL, "--schemas", "app_stub")
	waitFor(t, second, "waiting for lock "+key, time.Minute)

	firstResult := finish(t, firstDone)
	secondResult := finish(t, secondDone)

	taken, _ := secondResult.out.find("lock taken " + key)
	assert.False(t, taken.at.Before(firstResult.ended), "the keyless runs share postgres-migrate-<db>'s lock")
	assert.Contains(t, secondResult.out.texts(), "no migrations to apply")

	// The id Postgres holds is the key's FNV-1a: read it while a third run holds the lock.
	third, thirdDone := start(t, holdingPackageWithNewMigration(t, root, "app_stub"), dbURL, "--schemas", "app_stub")
	waitFor(t, third, "lock taken "+key, time.Minute)
	assert.Equal(t, lockID(key), heldAdvisoryLock(t, dbURL))
	finish(t, thirdDone)
}

// holdingPackageWithNewMigration copies root's schema and adds a second holding migration, so a run has
// something to apply and holds the lock while it does.
func holdingPackageWithNewMigration(t *testing.T, root, schema string) string {
	t.Helper()

	next := t.TempDir()
	schemaDir(t, next, schema, nil)

	src := filepath.Join(root, schema, "migrations")
	entries, err := os.ReadDir(src)
	require.NoError(t, err)

	for _, entry := range entries {
		in, err := os.Open(filepath.Join(src, entry.Name()))
		require.NoError(t, err)

		out, err := os.Create(filepath.Join(next, schema, "migrations", entry.Name()))
		require.NoError(t, err)

		_, err = io.Copy(out, in)
		require.NoError(t, err)
		require.NoError(t, in.Close())
		require.NoError(t, out.Close())
	}

	require.NoError(t, os.WriteFile(filepath.Join(next, schema, "migrations", "20260101000001_"+schema+"__again.sql"),
		[]byte(fmt.Sprintf("-- +goose Up\nSELECT pg_sleep(%d);\n\n-- +goose Down\nSELECT 1;\n", holdSeconds)), 0o600))

	return next
}

// heldAdvisoryLock reads the one session advisory lock held on the database, as the 64-bit id Postgres
// splits into classid (high half) and objid (low half).
func heldAdvisoryLock(t *testing.T, dbURL string) int64 {
	t.Helper()

	db, err := sql.Open("pgx", dbURL)
	require.NoError(t, err)

	defer db.Close()

	var id int64
	require.NoError(t, db.QueryRowContext(t.Context(),
		"SELECT ((classid::bigint << 32) | objid::bigint) FROM pg_locks WHERE locktype = 'advisory' AND granted").Scan(&id))

	return id
}

// TestUpAppliesInNameOrderAndSkipsAnEmptySchema: the schemas go in name order whatever --schemas gives,
// a schema with no migration yet is skipped, and the version table is inside each schema.
func TestUpAppliesInNameOrderAndSkipsAnEmptySchema(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA users; CREATE SCHEMA billing; CREATE SCHEMA audit")

	root := t.TempDir()
	for _, schema := range []string{"users", "billing"} {
		schemaDir(t, root, schema, map[string]string{
			"20260101000000_" + schema + "__notes.sql": fmt.Sprintf(
				"-- +goose Up\nCREATE TABLE %s.notes (id integer PRIMARY KEY);\n\n-- +goose Down\nDROP TABLE %s.notes;\n",
				schema, schema),
		})
	}

	schemaDir(t, root, "audit", nil)

	out, done := start(t, root, dbURL, "--schemas", "users,audit,billing")
	finish(t, done)

	texts := out.texts()
	assert.Equal(t, []string{
		"waiting for lock postgres-migrate-app",
		"lock taken postgres-migrate-app",
		"Schema audit: no migrations yet; skipped.",
		"Applying migrations for schema: billing",
	}, texts[:4])
	assert.Equal(t, "Applying migrations for schema: users", texts[5])

	db, err := sql.Open("pgx", dbURL)
	require.NoError(t, err)

	defer db.Close()

	var tables string
	require.NoError(t, db.QueryRowContext(t.Context(),
		"SELECT string_agg(table_schema || '.' || table_name, ',' ORDER BY 1) FROM information_schema.tables "+
			"WHERE table_schema IN ('users', 'billing', 'audit')").Scan(&tables))
	assert.Equal(t, "billing.goose_version,billing.notes,users.goose_version,users.notes", tables)
}

// openDB opens the database at dbURL for the length of the test. A run given it returns its connections to this
// pool rather than closing them, so a session lock it failed to release stays held where the test can see it.
func openDB(t *testing.T, dbURL string) *sql.DB {
	t.Helper()

	db, err := sql.Open("pgx", dbURL)
	require.NoError(t, err)

	t.Cleanup(func() { _ = db.Close() })

	return db
}

// advisoryLocks counts the advisory locks held on the database, by any session.
func advisoryLocks(t *testing.T, db *sql.DB) int {
	t.Helper()

	var held int
	require.NoError(t, db.QueryRowContext(context.WithoutCancel(t.Context()),
		"SELECT count(*) FROM pg_locks WHERE locktype = 'advisory'").Scan(&held))

	return held
}

// bounded is the test's context with a minute's deadline: a cancellation hook that never fires leaves a run polling
// for the lock, and the deadline ends it, failing the test by name rather than at go test's own timeout.
func bounded(t *testing.T) context.Context {
	t.Helper()

	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	t.Cleanup(cancel)

	return ctx
}

// TestAFailedMigrationIsNamedByItsSchemaAndFreesTheLock: a failing migration fails the run with exit 1, named by
// its schema, with no password in the error; the migrations applied before it are still printed; and the run
// releases the lock itself, before its database is closed.
func TestAFailedMigrationIsNamedByItsSchemaAndFreesTheLock(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA main")

	root := t.TempDir()
	schemaDir(t, root, "main", map[string]string{
		"20260101000000_main__first.sql":  "-- +goose Up\nCREATE TABLE main.first (id integer);\n\n-- +goose Down\nSELECT 1;\n",
		"20260101000001_main__broken.sql": "-- +goose Up\nCREATE TABLE main.t (id nosuchtype);\n\n-- +goose Down\nSELECT 1;\n",
	})

	out, done := start(t, root, dbURL, "--schemas", "main")

	r := <-done
	assert.Equal(t, 1, r.code)
	assert.Contains(t, r.stderr, "Schema main: goose up:")
	assert.Contains(t, r.stderr, "nosuchtype")
	assert.True(t, slices.ContainsFunc(out.texts(), func(l string) bool {
		return strings.HasPrefix(l, "main: applied 20260101000000_main__first.sql (")
	}), "the migration applied before the failure is printed: %v", out.texts())

	parsed, err := url.Parse(dbURL)
	require.NoError(t, err)

	password, _ := parsed.User.Password()
	assert.NotContains(t, r.stderr, password)

	// The same failure through up() on a database the test keeps open: closing the database cannot be what
	// frees the lock.
	exec(t, dbURL, "DROP SCHEMA main CASCADE; CREATE SCHEMA main")

	db := openDB(t, dbURL)
	err = up(t.Context(), db, migration{dbRoot: root, schemas: []string{"main"}, lockKey: "app/web", out: io.Discard})
	require.ErrorContains(t, err, "nosuchtype")
	assert.Zero(t, advisoryLocks(t, db), "the failed run left the lock held")
}

// TestSIGTERMDuringAMigrationCancelsTheRun: the context signal.NotifyContext cancels on SIGTERM, cancelled while
// a migration runs, ends the run with the cancellation as its error and releases the lock.
func TestSIGTERMDuringAMigrationCancelsTheRun(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA main")

	root := holdingPackage(t, "main")
	db := openDB(t, dbURL)

	ctx, cancel := context.WithCancel(t.Context())
	out := &lineLog{}
	errc := make(chan error, 1)

	go func() {
		errc <- up(ctx, db, migration{dbRoot: root, schemas: []string{"main"}, lockKey: "app/web", out: out})
	}()

	waitFor(t, out, "Applying migrations for schema: main", time.Minute)
	cancel()

	select {
	case err := <-errc:
		require.ErrorIs(t, err, context.Canceled)
		require.ErrorContains(t, err, "Schema main:")
	case <-time.After(holdSeconds * time.Second):
		t.Fatal("the cancelled run did not end before its migration would have")
	}

	assert.Zero(t, advisoryLocks(t, db), "the cancelled run left the lock held")
}

// TestALockWaitEndedEarlyNamesItsCause: a run whose wait for the lock ends before the 10 minutes, cancelled or
// with its connection lost, says so and never says the lock was not taken in time.
func TestALockWaitEndedEarlyNamesItsCause(t *testing.T) {
	dbURL := pgURL(t, "app")
	exec(t, dbURL, "CREATE SCHEMA main")

	root := holdingPackage(t, "main")
	const key = "app/web"

	holder := openDB(t, dbURL)
	_, err := holder.ExecContext(t.Context(), "SELECT pg_advisory_lock($1)", lockID(key))
	require.NoError(t, err)

	// A cancellation ends the wait with one message whichever moment it lands at (gco-devkit#1285): goose's own text
	// for it differs by moment. Each moment is reached by a hook, not by timing, and each cell checks its hook fired
	// there. The first attempt's start, before pgx sends the query, is TestACancelAsAQueryStartsIsNamedAsTheCancellation's.
	for _, at := range []struct {
		name string
		// setup returns the database the run is given, the writer it prints to, and whether the hook fired at its moment.
		setup func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool)
	}{
		{
			name: "before the first attempt",
			setup: func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool) {
				hook := &cancelOnLine{Writer: out, text: "waiting for lock " + key, cancel: cancel}

				return openDB(t, dbURL), hook, hook.fired.Load
			},
		},
		{
			name: "while the first attempt's prepare is in flight",
			setup: func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool) {
				hook := &cancelInFlight{match: "pg_try_advisory_lock", cancel: cancel}

				return tracedDB(t, dbURL, nil, hook), out, hook.timedOut.Load
			},
		},
		{
			name: "after the first attempt's prepare, before it executes",
			setup: func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool) {
				hook := &cancelAt{match: "pg_try_advisory_lock", point: prepared, cancel: cancel}

				return tracedDB(t, dbURL, hook, nil), out, hook.reached
			},
		},
		{
			name: "after an attempt finds the lock held",
			setup: func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool) {
				hook := &cancelAt{match: "pg_try_advisory_lock", point: ended, cancel: cancel}

				return tracedDB(t, dbURL, hook, nil), out, hook.reached
			},
		},
		{
			name: "as a later attempt starts",
			setup: func(t *testing.T, cancel func(), out io.Writer) (*sql.DB, io.Writer, func() bool) {
				hook := &cancelAt{match: "pg_try_advisory_lock", point: started, nth: 2, cancel: cancel}

				return tracedDB(t, dbURL, hook, nil), out, hook.reached
			},
		},
	} {
		t.Run("cancelled "+at.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(bounded(t))
			t.Cleanup(cancel)

			db, out, fired := at.setup(t, cancel, &lineLog{})

			err := up(ctx, db, migration{dbRoot: root, schemas: []string{"main"}, lockKey: key, out: out})
			require.ErrorIs(t, err, context.Canceled)
			assert.EqualError(t, err, "wait for lock "+key+" ended: context canceled")
			assert.True(t, fired(), "the hook cancelled at its moment")
			assert.Equal(t, 1, advisoryLocks(t, holder), "only the holder's lock is held")
		})
	}

	t.Run("connection lost", func(t *testing.T) {
		db := openDB(t, dbURL)
		db.SetMaxOpenConns(1)

		var pid int
		require.NoError(t, db.QueryRowContext(t.Context(), "SELECT pg_backend_pid()").Scan(&pid))

		out := &lineLog{}
		errc := make(chan error, 1)

		go func() {
			errc <- up(t.Context(), db, migration{dbRoot: root, schemas: []string{"main"}, lockKey: key, out: out})
		}()

		waitFor(t, out, "waiting for lock "+key, time.Minute)

		_, err := holder.ExecContext(t.Context(), "SELECT pg_terminate_backend($1)", pid)
		require.NoError(t, err)

		select {
		case err := <-errc:
			require.Error(t, err)
			assert.NotContains(t, err.Error(), "not taken within")
			assert.Contains(t, err.Error(), "wait for lock "+key+" ended: ")
		case <-time.After(time.Minute):
			t.Fatal("the run whose connection was lost kept waiting")
		}
	})
}

// cancelOnLine cancels the run's context, once, as the run prints text: before it next checks the context.
type cancelOnLine struct {
	io.Writer
	text   string
	cancel func()
	fired  atomic.Bool
}

func (c *cancelOnLine) Write(p []byte) (int, error) {
	n, err := c.Writer.Write(p)
	if strings.Contains(string(p), c.text) && c.fired.CompareAndSwap(false, true) {
		c.cancel()
	}

	return n, err
}

// cancelPoint is where in a query cancelAt cancels.
type cancelPoint int

const (
	// started: as the query starts, after the last context check (database/sql runs none before a query on a held
	// *sql.Conn) and before pgx sends it.
	started cancelPoint = iota
	// prepared: as pgx's prepare of the query has returned, before it executes.
	prepared
	// ended: as the query's rows close, its answer read.
	ended
)

// cancelAt cancels the run's context, once, at point in the nth query whose SQL holds match (the first when nth
// is 0), and records the point and the query it fired at.
type cancelAt struct {
	match  string
	point  cancelPoint
	nth    int32
	cancel func()
	seen   atomic.Int32
	fired  atomic.Bool
	// firedAt is the point it fired at, plus one; 0 until it fires.
	firedAt atomic.Int32
	// firedIn is how many matching queries had started when it fired: the one it fired in.
	firedIn atomic.Int32
}

// cancelAtKey marks a query's context as the one cancelAt cancels in.
type cancelAtKey struct{}

func (c *cancelAt) fire(at cancelPoint) {
	if c.fired.CompareAndSwap(false, true) {
		c.firedAt.Store(int32(at) + 1)
		c.firedIn.Store(c.seen.Load())
		c.cancel()
	}
}

// reached reports whether cancelAt fired at its own point, in its own (nth) query.
func (c *cancelAt) reached() bool {
	return c.firedAt.Load() == int32(c.point)+1 && c.firedIn.Load() == max(c.nth, 1)
}

// at reports whether sql is the query cancelAt cancels in, counting it.
func (c *cancelAt) at(sql string) bool {
	return strings.Contains(sql, c.match) && c.seen.Add(1) == max(c.nth, 1)
}

func (c *cancelAt) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if !c.at(data.SQL) {
		return ctx
	}

	if c.point == started {
		c.fire(started)
	}

	return context.WithValue(ctx, cancelAtKey{}, c)
}

func (c *cancelAt) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {
	if c.point == ended && ctx.Value(cancelAtKey{}) == c {
		c.fire(ended)
	}
}

func (c *cancelAt) TracePrepareStart(ctx context.Context, _ *pgx.Conn, data pgx.TracePrepareStartData) context.Context {
	if c.point == prepared && strings.Contains(data.SQL, c.match) {
		return context.WithValue(ctx, cancelAtKey{}, c)
	}

	return ctx
}

func (c *cancelAt) TracePrepareEnd(ctx context.Context, _ *pgx.Conn, _ pgx.TracePrepareEndData) {
	// A query not yet prepared is prepared under its own context, which TraceQueryStart may have marked for ended.
	if c.point == prepared && ctx.Value(cancelAtKey{}) == c {
		c.fire(prepared)
	}
}

// hookWait bounds how long cancelInFlight waits for pgx to answer its cancellation, so a pgx that stops setting the
// deadline fails the cell rather than hanging it.
const hookWait = 10 * time.Second

// cancelInFlight cancels the run's context, once, just after the first write carrying match has gone to the server.
// From then on every read waits for pgx to answer the cancellation by setting the connection's deadline, so the
// server's reply, however soon it arrives, can only be read past that deadline: the query is cancelled in flight,
// and timedOut records that a read ended on the deadline.
type cancelInFlight struct {
	match    string
	cancel   func()
	armed    atomic.Bool
	set      sync.Once
	deadline chan struct{}
	timedOut atomic.Bool
}

// dial is a pgconn DialFunc whose connections cancel as cancelInFlight describes.
func (c *cancelInFlight) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	conn, err := (&net.Dialer{}).DialContext(ctx, network, addr)
	if err != nil {
		return nil, err
	}

	return &inFlightConn{Conn: conn, c: c}, nil
}

// waitDeadline waits, at most hookWait, for the deadline pgx sets on the cancellation.
func (c *cancelInFlight) waitDeadline() {
	select {
	case <-c.deadline:
	case <-time.After(hookWait):
	}
}

type inFlightConn struct {
	net.Conn
	c *cancelInFlight
}

func (i *inFlightConn) Write(p []byte) (int, error) {
	n, err := i.Conn.Write(p)
	if bytes.Contains(p, []byte(i.c.match)) && i.c.armed.CompareAndSwap(false, true) {
		i.c.cancel()
		i.c.waitDeadline()
	}

	return n, err
}

func (i *inFlightConn) Read(p []byte) (int, error) {
	armed := i.c.armed.Load()
	if armed {
		i.c.waitDeadline()
	}

	n, err := i.Conn.Read(p)

	var netErr net.Error
	if armed && errors.As(err, &netErr) && netErr.Timeout() {
		i.c.timedOut.Store(true)
	}

	return n, err
}

func (i *inFlightConn) SetDeadline(t time.Time) error {
	err := i.Conn.SetDeadline(t)
	if !t.IsZero() && i.c.armed.Load() {
		i.c.set.Do(func() { close(i.c.deadline) })
	}

	return err
}

// tracedDB opens the database at dbURL for the length of the test, with tracer on its queries and, when inFlight
// is given, its connections dialled through it.
func tracedDB(t *testing.T, dbURL string, tracer pgx.QueryTracer, inFlight *cancelInFlight) *sql.DB {
	t.Helper()

	config, err := pgx.ParseConfig(dbURL)
	require.NoError(t, err)

	if tracer != nil {
		config.Tracer = tracer
	}

	if inFlight != nil {
		inFlight.deadline = make(chan struct{})
		config.DialFunc = inFlight.dial
	}

	db := stdlib.OpenDB(*config)
	t.Cleanup(func() { _ = db.Close() })

	return db
}

// TestACancelAsAQueryStartsIsNamedAsTheCancellation: SIGTERM landing just as a query starts ends the run with the
// cancellation in its error, never with a bad connection alone, and releases the lock. It lands at the first lock
// attempt, at goose's version-table check, and at goose's closing version read, after the migration has committed.
// The lock wait names the cancellation alone; goose's failures keep their text and gain a "run cancelled:" line. The
// SIGTERM is real, caught by the context main builds (signal.NotifyContext), so the error names the signal; a plain
// cancel names context.Canceled. Either way errors.Is(err, context.Canceled) holds, and database/sql's "connection is
// already closed" from closing the dropped connection is not repeated on a line of its own.
func TestACancelAsAQueryStartsIsNamedAsTheCancellation(t *testing.T) {
	dbURL := pgURL(t, "app")

	root := t.TempDir()
	schemaDir(t, root, "main", map[string]string{
		"20260101000000_main__one.sql": "-- +goose Up\nCREATE TABLE main.one (id integer);\n\n-- +goose Down\nDROP TABLE main.one;\n",
	})

	sigterm := func(t *testing.T) (context.Context, func()) {
		ctx, stop := signal.NotifyContext(bounded(t), syscall.SIGTERM)
		t.Cleanup(stop)

		return ctx, func() {
			if err := syscall.Kill(os.Getpid(), syscall.SIGTERM); err != nil {
				t.Errorf("send SIGTERM: %v", err)

				return
			}

			<-ctx.Done()
		}
	}

	plain := func(t *testing.T) (context.Context, func()) {
		ctx, cancel := context.WithCancel(bounded(t))
		t.Cleanup(cancel)

		return ctx, cancel
	}

	for _, at := range []struct {
		name, match, prefix string
		lockWait, committed bool
	}{
		{"the lock's", "pg_try_advisory_lock", "wait for lock app/web ended: ", true, false},
		{"goose's version-table check", "FROM pg_tables", "Schema main: ", false, false},
		{"goose's closing version read", "max(version_id)", "Schema main: ", false, true},
	} {
		for _, by := range []struct {
			name   string
			cancel func(*testing.T) (context.Context, func())
			cause  string
		}{
			{"SIGTERM", sigterm, "terminated signal received"},
			{"cancel", plain, "context canceled"},
		} {
			t.Run(at.name+" by "+by.name, func(t *testing.T) {
				// The closing read comes after the migration commits, so each case starts from an empty schema.
				exec(t, dbURL, "DROP SCHEMA IF EXISTS main CASCADE; CREATE SCHEMA main")

				ctx, cancel := by.cancel(t)

				config, err := pgx.ParseConfig(dbURL)
				require.NoError(t, err)

				hook := &cancelAt{match: at.match, point: started, cancel: cancel}
				config.Tracer = hook
				db := stdlib.OpenDB(*config)

				t.Cleanup(func() { _ = db.Close() })

				out := &lineLog{}
				err = up(ctx, db, migration{dbRoot: root, schemas: []string{"main"}, lockKey: "app/web", out: out})
				require.ErrorIs(t, err, context.Canceled)
				assert.True(t, hook.reached(), "the hook cancelled as the query started")

				if at.lockWait {
					assert.EqualError(t, err, at.prefix+by.cause)
				} else {
					assert.True(t, strings.HasPrefix(err.Error(), at.prefix), "the error names where the run ended: %v", err)
					assert.True(t, strings.HasSuffix(err.Error(), "\nrun cancelled: "+by.cause), "the error ends with the cancellation: %v", err)
				}

				assert.NotContains(t, err.Error(), "\nsql: connection is already closed", "closing the dropped connection is repeated")
				assert.Zero(t, advisoryLocks(t, openDB(t, dbURL)), "the cancelled run left the lock held")

				var committed bool
				require.NoError(t, openDB(t, dbURL).QueryRowContext(t.Context(),
					"SELECT to_regclass('main.one') IS NOT NULL").Scan(&committed))
				assert.Equal(t, at.committed, committed, "whether the migration had committed when the run ended")
				// A goose failure outside a migration prints none of the schema's, even one that committed.
				assert.False(t, slices.ContainsFunc(out.texts(), func(text string) bool {
					return strings.HasPrefix(text, "main: applied ")
				}), "the run printed an applied migration: %v", out.texts())
			})
		}
	}
}
