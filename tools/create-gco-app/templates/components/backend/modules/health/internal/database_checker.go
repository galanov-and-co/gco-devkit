package internal

import (
	"context"
	"fmt"
)

// Pinger is the minimal interface required to check database connectivity.
type Pinger interface {
	Ping(ctx context.Context) error
}

// DatabaseChecker implements health.Checker for database connectivity.
type DatabaseChecker struct {
	pinger Pinger
}

// NewDatabaseChecker creates a new DatabaseChecker backed by the given Pinger.
func NewDatabaseChecker(pinger Pinger) *DatabaseChecker {
	return &DatabaseChecker{pinger: pinger}
}

// Name returns the dependency name.
func (d *DatabaseChecker) Name() string { return "database" }

// Critical returns true: a database failure makes the service unhealthy.
func (d *DatabaseChecker) Critical() bool { return true }

// Check pings the database and returns any error.
func (d *DatabaseChecker) Check(ctx context.Context) error {
	if err := d.pinger.Ping(ctx); err != nil {
		return fmt.Errorf("database ping: %w", err)
	}
	return nil
}
