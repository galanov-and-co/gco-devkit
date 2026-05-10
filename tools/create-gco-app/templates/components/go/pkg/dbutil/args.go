// Package dbutil provides database query helpers.
package dbutil

import "fmt"

// ArgBuilder auto-increments Postgres placeholder numbers ($1, $2, ...) and
// collects the corresponding argument values. Eliminates placeholder-counting bugs
// in dynamic SQL queries.
type ArgBuilder struct {
	Args []any
}

// Add appends v to the argument list and returns the next placeholder string ($N).
func (b *ArgBuilder) Add(v any) string {
	b.Args = append(b.Args, v)
	return fmt.Sprintf("$%d", len(b.Args))
}
