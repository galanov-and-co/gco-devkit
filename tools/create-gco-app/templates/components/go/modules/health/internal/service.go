// Package internal contains the health module's internal implementation.
package internal

import "sync/atomic"

// Status constants for health check responses.
const (
	StatusHealthy   = "healthy"
	StatusUnhealthy = "unhealthy"
)

// CheckResult holds the outcome of a health check.
type CheckResult struct {
	Status  string
	Version string
}

// Service reports the process's own health: the shutdown flag and the
// version. It holds no dependency, so it can check none: a database or door
// that is down does not make the process unhealthy, and the hub's probe of
// /health must not restart a container for it.
type Service struct {
	version      string
	shuttingDown atomic.Bool
}

// NewService creates a new health check service.
func NewService(version string) *Service {
	return &Service{version: version}
}

// Check reports unhealthy once shutdown has begun, and healthy before.
func (s *Service) Check() CheckResult {
	if s.shuttingDown.Load() {
		return CheckResult{Status: StatusUnhealthy, Version: s.version}
	}
	return CheckResult{Status: StatusHealthy, Version: s.version}
}

// SetShuttingDown marks the service as shutting down.
func (s *Service) SetShuttingDown() {
	s.shuttingDown.Store(true)
}
