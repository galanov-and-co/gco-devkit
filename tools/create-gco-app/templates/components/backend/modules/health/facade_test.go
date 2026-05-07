package health_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/modules/health"
	"github.com/galanov-and-co/new-project-template/backend/api/pkg/api"
)

// facadeChecker is a minimal health.Checker for facade tests.
type facadeChecker struct {
	name     string
	critical bool
	err      error
}

func (c *facadeChecker) Name() string                  { return c.name }
func (c *facadeChecker) Critical() bool                { return c.critical }
func (c *facadeChecker) Check(_ context.Context) error { return c.err }

// testServer satisfies api.StrictServerInterface by wrapping the health module.
type testServer struct {
	health *health.Module
}

func (s *testServer) GetHealth(ctx context.Context, req api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	resp, err := s.health.GetHealth(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("health: %w", err)
	}
	return resp, nil
}

// newTestHandler wires the health module into a generated HTTP handler for testing.
func newTestHandler(mod *health.Module) http.Handler {
	mux := http.NewServeMux()
	api.HandlerFromMux(api.NewStrictHandler(&testServer{health: mod}, nil), mux)
	return mux
}

// --- Module-level GetHealth via facade ---

func TestModuleGetHealth_Healthy(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{&facadeChecker{name: "database", critical: true}},
		Version:  "v1.2.3",
	})

	resp, err := mod.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok, "expected GetHealth200JSONResponse, got %T", resp)
	assert.Equal(t, api.HealthResponseStatusHealthy, resp200.Status)
	assert.Equal(t, "v1.2.3", resp200.Version)
	assert.Nil(t, resp200.Dependencies)
}

func TestModuleGetHealth_NoCheckers_Healthy(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: nil,
		Version:  "v1.0.0",
	})

	resp, err := mod.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok, "expected GetHealth200JSONResponse, got %T", resp)
	assert.Equal(t, api.HealthResponseStatusHealthy, resp200.Status)
}

// --- HTTP routing via handler ---

func TestModuleGetHealth_HTTPRouting_Healthy(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{&facadeChecker{name: "database", critical: true}},
		Version:  "v1.2.3",
	})

	handler := newTestHandler(mod)

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	assert.JSONEq(t, `{"status":"healthy","version":"v1.2.3"}`, rec.Body.String())
}

func TestModuleGetHealth_HTTPRouting_Unhealthy(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{
			&facadeChecker{name: "database", critical: true, err: errors.New("timeout")},
		},
		Version: "v1.2.3",
	})

	handler := newTestHandler(mod)

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	assert.JSONEq(t, `{"status":"unhealthy","version":"v1.2.3"}`, rec.Body.String())
}

func TestModuleGetHealth_HTTPRouting_Degraded(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{
			&facadeChecker{name: "cache", critical: false, err: errors.New("miss")},
		},
		Version: "v1.2.3",
	})

	handler := newTestHandler(mod)

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	assert.JSONEq(t, `{"status":"degraded","version":"v1.2.3"}`, rec.Body.String())
}

// --- Verbose query parameter ---

func TestModuleGetHealth_VerboseTrue_HasDependencies(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{
			&facadeChecker{name: "database", critical: true},
		},
		Version: "v1.2.3",
	})

	handler := newTestHandler(mod)

	req := httptest.NewRequest(http.MethodGet, "/health?verbose=true", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	body := rec.Body.String()
	assert.Contains(t, body, `"dependencies"`)
	assert.Contains(t, body, `"database"`)
}

func TestModuleGetHealth_VerboseFalse_NoDependencies(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{
			&facadeChecker{name: "database", critical: true},
		},
		Version: "v1.2.3",
	})

	handler := newTestHandler(mod)

	req := httptest.NewRequest(http.MethodGet, "/health?verbose=false", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	assert.JSONEq(t, `{"status":"healthy","version":"v1.2.3"}`, rec.Body.String())
}

// --- SetShuttingDown ---

func TestModuleSetShuttingDown_ChangesRouteResponse(t *testing.T) {
	mod := health.New(health.Deps{
		Checkers: []health.Checker{&facadeChecker{name: "database", critical: true}},
		Version:  "v1.2.3",
	})

	handler := newTestHandler(mod)
	mod.SetShuttingDown()

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	require.Equal(t, http.StatusServiceUnavailable, rec.Code)
	assert.JSONEq(t, `{"status":"unhealthy","version":"v1.2.3"}`, rec.Body.String())
}

// --- Handler error wrapping ---

func TestModuleGetHealth_HandlerError_WrapsAndReturns(t *testing.T) {
	sentinel := errors.New("db exploded")

	mod := health.NewWithHandler(
		nil,
		"v1.0.0",
		func(_ context.Context, _ api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
			return nil, fmt.Errorf("handler: %w", sentinel)
		},
	)

	_, err := mod.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.Error(t, err)
	require.ErrorIs(t, err, sentinel)
	assert.Contains(t, err.Error(), "health check:")
}

// --- DatabaseChecker ---

func TestDatabaseChecker_Name(t *testing.T) {
	checker := health.NewDatabaseChecker(&fakePinger{})
	assert.Equal(t, "database", checker.Name())
}

func TestDatabaseChecker_Critical(t *testing.T) {
	checker := health.NewDatabaseChecker(&fakePinger{})
	assert.True(t, checker.Critical())
}

func TestDatabaseChecker_Check_Pass(t *testing.T) {
	checker := health.NewDatabaseChecker(&fakePinger{})
	assert.NoError(t, checker.Check(t.Context()))
}

func TestDatabaseChecker_Check_Fail(t *testing.T) {
	checker := health.NewDatabaseChecker(&fakePinger{err: errors.New("refused")})
	assert.Error(t, checker.Check(t.Context()))
}

// fakePinger implements health.DBPinger for DatabaseChecker tests.
type fakePinger struct {
	err error
}

func (p *fakePinger) Ping(_ context.Context) error { return p.err }

// Compile-time check: *fakePinger satisfies health.DBPinger.
var _ health.DBPinger = (*fakePinger)(nil)
