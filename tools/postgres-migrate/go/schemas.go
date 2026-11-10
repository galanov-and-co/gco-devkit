package main

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// isSchemaDir reports whether dir is a schema directory: one holding both schema.sql and migrations/.
func isSchemaDir(dir string) bool {
	if _, err := os.Stat(filepath.Join(dir, "schema.sql")); err != nil {
		return false
	}

	info, err := os.Stat(filepath.Join(dir, "migrations"))

	return err == nil && info.IsDir()
}

// discoverSchemas returns every schema directory of the database package at dbRoot, sorted by name.
func discoverSchemas(dbRoot string) ([]string, error) {
	entries, err := os.ReadDir(dbRoot)
	if err != nil {
		return nil, fmt.Errorf("read the database package %s: %w", dbRoot, err)
	}

	var schemas []string

	for _, entry := range entries {
		if entry.IsDir() && isSchemaDir(filepath.Join(dbRoot, entry.Name())) {
			schemas = append(schemas, entry.Name())
		}
	}

	slices.Sort(schemas)

	return schemas, nil
}

// selectSchemas returns the schemas `--schemas a,b` names, as listed. Each must be a schema directory of
// the package; an empty, unknown or repeated name is refused by name, so a deployer passing the wrong list
// stops before anything touches the database.
func selectSchemas(dbRoot, list string) ([]string, error) {
	names := strings.Split(list, ",")
	for i := range names {
		names[i] = strings.TrimSpace(names[i])
		if names[i] == "" {
			return nil, fmt.Errorf("--schemas takes a comma-separated list of schema names, got %q", list)
		}
	}

	known, err := discoverSchemas(dbRoot)
	if err != nil {
		return nil, err
	}

	seen := map[string]bool{}

	for _, name := range names {
		if seen[name] {
			return nil, fmt.Errorf("--schemas names %q twice", name)
		}

		seen[name] = true

		if !slices.Contains(known, name) {
			have := strings.Join(known, ", ")
			if have == "" {
				have = "none"
			}

			return nil, fmt.Errorf("--schemas names %q, which is not a schema directory (schema.sql and migrations/) "+
				"of this database package; it has: %s", name, have)
		}
	}

	return names, nil
}

// applyOrder is the order every runner applies schemas in: by name, whatever order they are given in. The
// TypeScript runner's `up` applies the same order; testdata/schema-order.json holds the two equal.
func applyOrder(schemas []string) []string {
	ordered := slices.Clone(schemas)
	slices.Sort(ordered)

	return ordered
}

// hasMigrations reports whether a schema's migrations/ holds any .sql file. goose refuses an empty
// directory, so a schema with none is skipped.
func hasMigrations(dbRoot, schema string) (bool, error) {
	matches, err := filepath.Glob(filepath.Join(dbRoot, schema, "migrations", "*.sql"))
	if err != nil {
		return false, fmt.Errorf("list migrations: %w", err)
	}

	return len(matches) > 0, nil
}
