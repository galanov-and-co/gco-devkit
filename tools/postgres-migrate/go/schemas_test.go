package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// schemaDir makes a schema directory under root with the given migrations (file name → SQL).
func schemaDir(t *testing.T, root, name string, migrations map[string]string) {
	t.Helper()

	dir := filepath.Join(root, name, "migrations")
	require.NoError(t, os.MkdirAll(dir, 0o750))
	require.NoError(t, os.WriteFile(filepath.Join(root, name, "schema.sql"), nil, 0o600))

	for file, sql := range migrations {
		require.NoError(t, os.WriteFile(filepath.Join(dir, file), []byte(sql), 0o600))
	}
}

func TestSchemaOrderEqualsTheTypeScriptRunners(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "schema-order.json"))
	require.NoError(t, err)

	var fixture struct {
		Cases []struct {
			Given   []string `json:"given"`
			Applied []string `json:"applied"`
		} `json:"cases"`
	}
	require.NoError(t, json.Unmarshal(raw, &fixture))
	require.NotEmpty(t, fixture.Cases)

	for _, c := range fixture.Cases {
		given := append([]string(nil), c.Given...)
		assert.Equal(t, c.Applied, applyOrder(c.Given), "given %v", c.Given)
		assert.Equal(t, given, c.Given, "applyOrder leaves its argument as given")
	}
}

func TestSelectSchemas(t *testing.T) {
	root := t.TempDir()
	schemaDir(t, root, "billing", nil)
	schemaDir(t, root, "users", nil)
	require.NoError(t, os.MkdirAll(filepath.Join(root, "node_modules"), 0o750))

	got, err := selectSchemas(root, "users, billing")
	require.NoError(t, err)
	assert.Equal(t, []string{"users", "billing"}, got)

	_, err = selectSchemas(root, "billing,ghost")
	require.EqualError(t, err, `--schemas names "ghost", which is not a schema directory (schema.sql and migrations/) `+
		`of this database package; it has: billing, users`)

	_, err = selectSchemas(root, "node_modules")
	require.ErrorContains(t, err, `--schemas names "node_modules", which is not a schema directory`)

	_, err = selectSchemas(root, "billing,billing")
	require.EqualError(t, err, `--schemas names "billing" twice`)

	_, err = selectSchemas(root, "billing,")
	require.ErrorContains(t, err, "comma-separated list")

	_, err = selectSchemas(t.TempDir(), "main")
	require.ErrorContains(t, err, "it has: none")

	_, err = selectSchemas(filepath.Join(root, "absent"), "main")
	require.ErrorContains(t, err, "read the database package")
}

func TestParseUpArgs(t *testing.T) {
	got, err := parseUpArgs([]string{"--schemas", "a,b"})
	require.NoError(t, err)
	assert.Equal(t, upArgs{schemas: "a,b"}, got)

	got, err = parseUpArgs([]string{"--schemas=a", "--lock-key", "app/web"})
	require.NoError(t, err)
	assert.Equal(t, upArgs{schemas: "a", lockKey: "app/web"}, got)

	_, err = parseUpArgs(nil)
	require.EqualError(t, err, "up needs --schemas a,b: the schemas this job migrates")

	_, err = parseUpArgs([]string{"--schemas"})
	require.ErrorContains(t, err, "flag needs an argument")

	_, err = parseUpArgs([]string{"--schemas", "a", "production"})
	require.ErrorContains(t, err, `unknown argument "production"`)

	_, err = parseUpArgs([]string{"--schemas", "a", "--target", "x"})
	require.ErrorContains(t, err, "flag provided but not defined: -target")

	_, err = parseUpArgs([]string{"--schemas", "a", "--lock-key="})
	require.EqualError(t, err, "--lock-key needs a value: --lock-key <db>/<service>")
}

func TestReadMigrationURL(t *testing.T) {
	dir := t.TempDir()

	_, err := readMigrationURL(dir)
	require.ErrorContains(t, err, filepath.Join(dir, "MIGRATION_DB_URL")+" could not be read")

	require.NoError(t, os.WriteFile(filepath.Join(dir, "MIGRATION_DB_URL"), []byte("\n"), 0o600))
	_, err = readMigrationURL(dir)
	require.EqualError(t, err, filepath.Join(dir, "MIGRATION_DB_URL")+" is empty: it must hold the migration role's URL")

	require.NoError(t, os.WriteFile(filepath.Join(dir, "MIGRATION_DB_URL"), []byte("postgres://m@db:5432/app\n"), 0o600))
	url, err := readMigrationURL(dir)
	require.NoError(t, err)
	assert.Equal(t, "postgres://m@db:5432/app", url)
}

func TestDefaultLockKeyIsTheDatabaseTheURLNames(t *testing.T) {
	key, err := defaultLockKey("postgres://migrator:s3cret@db:5432/app_dev?sslmode=disable")
	require.NoError(t, err)
	assert.Equal(t, "postgres-migrate-app_dev", key)

	_, err = defaultLockKey("postgres://migrator:s3cret@db:5432/?sslmode=disable&database=")
	require.ErrorContains(t, err, "names no database")

	_, err = defaultLockKey("postgres://migrator:s3cret@db:notaport/app")
	require.Error(t, err)
	assert.NotContains(t, err.Error(), "s3cret")
}

func TestLockIDIsFNV1a64(t *testing.T) {
	// FNV-1a 64 of "" is its offset basis, and of "a" a published test vector.
	assert.Equal(t, int64(-3750763034362895579), lockID(""))    // 0xcbf29ce484222325
	assert.Equal(t, int64(-5808556873153909620), lockID("a"))   // 0xaf63dc4c8601ec8c
	assert.NotEqual(t, lockID("app/web"), lockID("app/worker")) // two keys, two locks
}

func TestRunRefusesBeforeTheDatabase(t *testing.T) {
	root := t.TempDir()
	schemaDir(t, root, "main", nil)

	var out, errOut bytes.Buffer
	e := env{dbRoot: root, secretsDir: t.TempDir(), stdout: &out, stderr: &errOut}

	assert.Equal(t, 2, run(t.Context(), nil, e))
	assert.Contains(t, errOut.String(), "Usage: migrate up --schemas a,b")

	errOut.Reset()
	assert.Equal(t, 1, run(t.Context(), []string{"up", "--schemas", "ghost"}, e))
	assert.Contains(t, errOut.String(), `--schemas names "ghost"`)

	errOut.Reset()
	assert.Equal(t, 1, run(t.Context(), []string{"up", "--schemas", "main"}, e))
	assert.Contains(t, errOut.String(), "MIGRATION_DB_URL could not be read")
	assert.Empty(t, out.String(), "nothing is printed before the checks pass")
}

// TestRunExitCodes: every usage error exits 2 before anything else is read; an error past the arguments exits 1.
func TestRunExitCodes(t *testing.T) {
	root := t.TempDir()
	schemaDir(t, root, "main", nil)

	for _, c := range []struct {
		name string
		args []string
		code int
		says string
	}{
		{"no command", nil, 2, "Usage: migrate up"},
		{"unknown command", []string{"down"}, 2, "Usage: migrate up"},
		{"undefined flag", []string{"up", "--schemas", "main", "--target", "x"}, 2, "flag provided but not defined"},
		{"flag without its value", []string{"up", "--schemas"}, 2, "flag needs an argument"},
		{"missing --schemas", []string{"up"}, 2, "up needs --schemas"},
		{"unknown argument", []string{"up", "--schemas", "main", "production"}, 2, `unknown argument "production"`},
		{"empty --lock-key", []string{"up", "--schemas", "main", "--lock-key="}, 2, "--lock-key needs a value"},
		{"empty schema name", []string{"up", "--schemas", "main,"}, 2, "comma-separated list"},
		{"repeated schema", []string{"up", "--schemas", "main,main"}, 2, `names "main" twice`},
		{"schema not in the package", []string{"up", "--schemas", "ghost"}, 1, `--schemas names "ghost"`},
		{"no secret", []string{"up", "--schemas", "main"}, 1, "MIGRATION_DB_URL could not be read"},
	} {
		t.Run(c.name, func(t *testing.T) {
			var out, errOut bytes.Buffer

			code := run(t.Context(), c.args, env{dbRoot: root, secretsDir: t.TempDir(), stdout: &out, stderr: &errOut})
			assert.Equal(t, c.code, code, "stderr: %s", errOut.String())
			assert.Contains(t, errOut.String(), c.says)
			assert.Empty(t, out.String())
		})
	}
}
