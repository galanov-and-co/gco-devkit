// Package health provides the health check module for the application.
package health

import "context"

// Checker is a named health dependency that can report its status.
type Checker interface {
	Name() string
	Critical() bool
	Check(ctx context.Context) error
}
