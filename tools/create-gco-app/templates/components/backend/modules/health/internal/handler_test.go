package internal_test

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/modules/health/internal"
	"github.com/galanov-and-co/new-project-template/backend/api/pkg/api"
)

// mockHealthChecker implements internal.HealthChecker for handler tests.
type mockHealthChecker struct {
	result internal.CheckResult
}

func (m *mockHealthChecker) Check(_ context.Context, _ bool) internal.CheckResult {
	return m.result
}

// --- Status-code routing ---

func TestHandler_GetHealth_Healthy_Returns200(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "healthy", Version: "v1.0.0"},
	})

	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	_, ok := resp.(api.GetHealth200JSONResponse)
	assert.True(t, ok, "healthy → 200, got %T", resp)
}

func TestHandler_GetHealth_Degraded_Returns200(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "degraded", Version: "v1.0.0"},
	})

	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	_, ok := resp.(api.GetHealth200JSONResponse)
	assert.True(t, ok, "degraded → 200, got %T", resp)
}

func TestHandler_GetHealth_Unhealthy_Returns503(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "unhealthy", Version: "v1.0.0"},
	})

	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	_, ok := resp.(api.GetHealth503JSONResponse)
	assert.True(t, ok, "unhealthy → 503, got %T", resp)
}

// --- HTTP status code table-driven test ---

func TestHandler_GetHealth_HTTPStatusCodes(t *testing.T) {
	tests := []struct {
		name         string
		status       string
		expectedType string
	}{
		{"healthy returns 200", "healthy", "GetHealth200JSONResponse"},
		{"degraded returns 200", "degraded", "GetHealth200JSONResponse"},
		{"unhealthy returns 503", "unhealthy", "GetHealth503JSONResponse"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := internal.NewHandler(&mockHealthChecker{
				result: internal.CheckResult{Status: tt.status, Version: "v1"},
			})

			resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
			require.NoError(t, err)

			switch tt.expectedType {
			case "GetHealth200JSONResponse":
				_, ok := resp.(api.GetHealth200JSONResponse)
				assert.True(t, ok, "expected GetHealth200JSONResponse for status %q, got %T", tt.status, resp)
			case "GetHealth503JSONResponse":
				_, ok := resp.(api.GetHealth503JSONResponse)
				assert.True(t, ok, "expected GetHealth503JSONResponse for status %q, got %T", tt.status, resp)
			}
		})
	}
}

// --- Verbose wiring ---

func TestHandler_GetHealth_VerboseTrue_DependenciesPresent(t *testing.T) {
	deps := map[string]internal.DependencyResult{
		"database": {Status: "healthy", Critical: true},
	}
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "healthy", Version: "v1.0.0", Dependencies: deps},
	})

	verbose := api.GetHealthParamsVerbose("true")
	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{
		Params: api.GetHealthParams{Verbose: &verbose},
	})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok)

	// Marshal to verify JSON contains "dependencies" key.
	raw, err := json.Marshal(resp200)
	require.NoError(t, err)

	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	assert.Contains(t, m, "dependencies", "dependencies key must be present when verbose=true")

	depsVal, ok := m["dependencies"].(map[string]any)
	require.True(t, ok, "dependencies must be an object")
	assert.Contains(t, depsVal, "database")
}

func TestHandler_GetHealth_VerboseFalse_DependenciesAbsent(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "healthy", Version: "v1.0.0"},
	})

	verbose := api.GetHealthParamsVerbose("false")
	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{
		Params: api.GetHealthParams{Verbose: &verbose},
	})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok)

	raw, err := json.Marshal(resp200)
	require.NoError(t, err)

	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	assert.NotContains(t, m, "dependencies", "dependencies key must be absent when verbose=false")
}

func TestHandler_GetHealth_VerboseNil_DependenciesAbsent(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "healthy", Version: "v1.0.0"},
	})

	// No verbose param.
	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok)

	raw, err := json.Marshal(resp200)
	require.NoError(t, err)

	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	assert.NotContains(t, m, "dependencies", "dependencies key must be absent when verbose param is nil")
}

// --- Wire format ---

func TestHandler_GetHealth_WireFormat(t *testing.T) {
	h := internal.NewHandler(&mockHealthChecker{
		result: internal.CheckResult{Status: "healthy", Version: "v1.0.0"},
	})

	resp, err := h.GetHealth(t.Context(), api.GetHealthRequestObject{})
	require.NoError(t, err)

	resp200, ok := resp.(api.GetHealth200JSONResponse)
	require.True(t, ok, "expected GetHealth200JSONResponse, got %T", resp)

	raw, err := json.Marshal(resp200)
	require.NoError(t, err)

	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))

	assert.Contains(t, m, "status")
	assert.Contains(t, m, "version")
	assert.Equal(t, "healthy", m["status"])
	assert.Equal(t, "v1.0.0", m["version"])
}
