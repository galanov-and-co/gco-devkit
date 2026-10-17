// Package health reports the process's own health: the shutdown flag and the
// version. It checks no dependency, by construction: a database or door that
// is down does not make the process unhealthy.
package health

// Deps holds the health module's inputs: the version it reports, and no
// dependency to check.
type Deps struct {
	Version string
}
