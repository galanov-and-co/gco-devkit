package internal_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/modules/health/internal"
)

// mockChecker implements health.Checker for use in service tests.
type mockChecker struct {
	name     string
	critical bool
	err      error
}

func (m *mockChecker) Name() string                  { return m.name }
func (m *mockChecker) Critical() bool                { return m.critical }
func (m *mockChecker) Check(_ context.Context) error { return m.err }

// newService is a test helper that creates a Service with the given checkers.
func newService(checkers ...internal.Checker) *internal.Service {
	return internal.NewService(checkers, "v1.0.0")
}

// --- Rule 1: shutting down overrides everything ---

func TestService_Check_ShuttingDown_Overrides(t *testing.T) {
	svc := newService(&mockChecker{name: "db", critical: true, err: nil})
	svc.SetShuttingDown()

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "unhealthy", result.Status)
}

func TestService_Check_ShuttingDown_VersionPreserved(t *testing.T) {
	svc := internal.NewService(nil, "v2.0.0")
	svc.SetShuttingDown()

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "v2.0.0", result.Version)
}

// --- Rule 2: critical checker failure → unhealthy ---

func TestService_Check_CriticalFailure_Unhealthy(t *testing.T) {
	svc := newService(&mockChecker{name: "db", critical: true, err: errors.New("timeout")})

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "unhealthy", result.Status)
}

// --- Rule 3: non-critical checker failure → degraded ---

func TestService_Check_NonCriticalFailure_Degraded(t *testing.T) {
	svc := newService(&mockChecker{name: "cache", critical: false, err: errors.New("miss")})

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "degraded", result.Status)
}

// Critical failure takes priority over non-critical failure.
func TestService_Check_CriticalPriorityOverNonCritical(t *testing.T) {
	svc := newService(
		&mockChecker{name: "cache", critical: false, err: errors.New("miss")},
		&mockChecker{name: "db", critical: true, err: errors.New("timeout")},
	)

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "unhealthy", result.Status)
}

// --- Rule 4: all checkers pass → healthy ---

func TestService_Check_AllPass_Healthy(t *testing.T) {
	svc := newService(
		&mockChecker{name: "db", critical: true, err: nil},
		&mockChecker{name: "cache", critical: false, err: nil},
	)

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "healthy", result.Status)
}

func TestService_Check_NoCheckers_Healthy(t *testing.T) {
	svc := newService()

	result := svc.Check(t.Context(), false)

	assert.Equal(t, "healthy", result.Status)
}

// --- Verbose flag ---

func TestService_Check_VerboseTrue_PopulatesDependencies(t *testing.T) {
	svc := newService(
		&mockChecker{name: "db", critical: true, err: nil},
		&mockChecker{name: "cache", critical: false, err: errors.New("miss")},
	)

	result := svc.Check(t.Context(), true)

	require.NotNil(t, result.Dependencies, "dependencies must be populated when verbose=true")
	assert.Equal(t, "healthy", result.Dependencies["db"].Status)
	assert.True(t, result.Dependencies["db"].Critical)
	assert.Equal(t, "degraded", result.Dependencies["cache"].Status)
	assert.False(t, result.Dependencies["cache"].Critical)
}

func TestService_Check_VerboseTrue_CriticalFailure_DependencyUnhealthy(t *testing.T) {
	svc := newService(&mockChecker{name: "db", critical: true, err: errors.New("timeout")})

	result := svc.Check(t.Context(), true)

	require.NotNil(t, result.Dependencies, "dependencies must be populated when verbose=true")
	assert.Equal(t, "unhealthy", result.Dependencies["db"].Status)
	assert.True(t, result.Dependencies["db"].Critical)
}

func TestService_Check_VerboseFalse_DependenciesAbsent(t *testing.T) {
	svc := newService(&mockChecker{name: "db", critical: true, err: nil})

	result := svc.Check(t.Context(), false)

	assert.Nil(t, result.Dependencies, "dependencies must be nil when verbose=false")
}

func TestService_Check_ShuttingDown_VerboseTrue_PopulatesDependencies(t *testing.T) {
	svc := newService(&mockChecker{name: "db", critical: true, err: nil})
	svc.SetShuttingDown()

	result := svc.Check(t.Context(), true)

	assert.Equal(t, "unhealthy", result.Status)
	require.NotNil(t, result.Dependencies)
	assert.Equal(t, "healthy", result.Dependencies["db"].Status)
}
