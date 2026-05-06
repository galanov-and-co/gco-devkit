// Package internal contains the health module's internal implementation.
package internal

import (
	"context"
	"sync/atomic"
)

// Status constants for health check responses.
const (
	StatusHealthy   = "healthy"
	StatusDegraded  = "degraded"
	StatusUnhealthy = "unhealthy"
)

// Checker is the interface for health dependency checkers (mirrors health.Checker).
// Defined here to avoid a circular import: health → internal → health.
type Checker interface {
	Name() string
	Critical() bool
	Check(ctx context.Context) error
}

// DependencyResult holds the outcome of a single dependency check.
type DependencyResult struct {
	Status   string
	Critical bool
}

// CheckResult holds the outcome of a health check.
type CheckResult struct {
	Status       string
	Version      string
	Dependencies map[string]DependencyResult
}

// checkerOutcome is an internal record of one checker's run.
type checkerOutcome struct {
	name     string
	critical bool
	err      error
}

// Service implements health check logic.
type Service struct {
	checkers     []Checker
	version      string
	shuttingDown atomic.Bool
}

// NewService creates a new health check service.
func NewService(checkers []Checker, version string) *Service {
	return &Service{
		checkers: checkers,
		version:  version,
	}
}

// Check performs a health check and returns the result.
// verbose=true populates the Dependencies map; verbose=false leaves it nil.
func (s *Service) Check(ctx context.Context, verbose bool) CheckResult {
	// Rule 1: shutting down overrides everything.
	if s.shuttingDown.Load() {
		return s.shuttingDownResult(ctx, verbose)
	}

	outcomes := s.runCheckers(ctx)
	status := aggregateStatus(outcomes)

	result := CheckResult{Status: status, Version: s.version}
	if verbose {
		result.Dependencies = outcomesToDeps(outcomes)
	}

	return result
}

// SetShuttingDown marks the service as shutting down.
func (s *Service) SetShuttingDown() {
	s.shuttingDown.Store(true)
}

// shuttingDownResult builds the result for the shutting-down state.
func (s *Service) shuttingDownResult(ctx context.Context, verbose bool) CheckResult {
	result := CheckResult{Status: StatusUnhealthy, Version: s.version}
	if verbose {
		result.Dependencies = s.collectDependencies(ctx)
	}
	return result
}

// runCheckers executes all checkers and returns their outcomes.
func (s *Service) runCheckers(ctx context.Context) []checkerOutcome {
	outcomes := make([]checkerOutcome, 0, len(s.checkers))
	for _, c := range s.checkers {
		outcomes = append(outcomes, checkerOutcome{
			name:     c.Name(),
			critical: c.Critical(),
			err:      c.Check(ctx),
		})
	}
	return outcomes
}

// aggregateStatus applies the four-rule priority to determine overall status.
func aggregateStatus(outcomes []checkerOutcome) string {
	status := StatusHealthy
	for _, o := range outcomes {
		if o.err == nil {
			continue
		}
		if o.critical {
			return StatusUnhealthy // Rule 2: critical → unhealthy, stop.
		}
		status = StatusDegraded // Rule 3: non-critical → degraded.
	}
	return status
}

// outcomesToDeps converts checker outcomes into the dependency map.
func outcomesToDeps(outcomes []checkerOutcome) map[string]DependencyResult {
	deps := make(map[string]DependencyResult, len(outcomes))
	for _, o := range outcomes {
		deps[o.name] = DependencyResult{
			Status:   depStatus(o),
			Critical: o.critical,
		}
	}
	return deps
}

// depStatus maps a single checker outcome to its status string.
func depStatus(o checkerOutcome) string {
	if o.err == nil {
		return StatusHealthy
	}
	if o.critical {
		return StatusUnhealthy
	}
	return StatusDegraded
}

// collectDependencies runs all checkers and returns the dependency map.
func (s *Service) collectDependencies(ctx context.Context) map[string]DependencyResult {
	outcomes := s.runCheckers(ctx)
	return outcomesToDeps(outcomes)
}
