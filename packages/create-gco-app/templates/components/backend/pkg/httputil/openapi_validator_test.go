package httputil_test

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/httputil"
)

func ptr(s string) *string { return &s }

func testHealthSchema() *openapi3.Schema {
	return openapi3.NewObjectSchema().
		WithProperty("status", openapi3.NewStringSchema()).
		WithProperty("db", openapi3.NewStringSchema()).
		WithProperty("version", openapi3.NewStringSchema()).
		WithRequired([]string{"status", "db", "version"})
}

func loadHealthSpec(t *testing.T) *openapi3.T {
	t.Helper()

	healthSchema := testHealthSchema()
	spec := &openapi3.T{
		OpenAPI: "3.0.3",
		Info:    &openapi3.Info{Title: "Test", Version: "1.0"},
		Paths:   openapi3.NewPaths(),
	}
	spec.Paths.Set("/health", &openapi3.PathItem{
		Get: &openapi3.Operation{
			OperationID: "getHealth",
			Responses: openapi3.NewResponses(
				openapi3.WithStatus(200, &openapi3.ResponseRef{
					Value: &openapi3.Response{
						Description: ptr("OK"),
						Content:     openapi3.NewContentWithJSONSchema(healthSchema),
					},
				}),
			),
		},
	})

	err := spec.Validate(t.Context())
	require.NoError(t, err)

	return spec
}

func loadBodyValidationSpec(t *testing.T) *openapi3.T {
	t.Helper()

	echoSchema := openapi3.NewObjectSchema().
		WithProperty("name", openapi3.NewStringSchema()).
		WithRequired([]string{"name"})

	spec := &openapi3.T{
		OpenAPI: "3.0.3",
		Info:    &openapi3.Info{Title: "Validation Test", Version: "1.0"},
		Paths:   openapi3.NewPaths(),
	}
	spec.Paths.Set("/echo", &openapi3.PathItem{
		Post: &openapi3.Operation{
			OperationID: "echo",
			RequestBody: &openapi3.RequestBodyRef{
				Value: openapi3.NewRequestBody().WithRequired(true).WithJSONSchema(echoSchema),
			},
			Responses: openapi3.NewResponses(
				openapi3.WithStatus(200, &openapi3.ResponseRef{
					Value: &openapi3.Response{
						Description: ptr("OK"),
						Content:     openapi3.NewContentWithJSONSchema(echoSchema),
					},
				}),
			),
		},
	})

	err := spec.Validate(t.Context())
	require.NoError(t, err)

	return spec
}

func TestOpenAPIValidation_ValidRequest_PassesThrough(t *testing.T) {
	spec := loadHealthSpec(t)

	mw, err := httputil.OpenAPIValidation(spec)
	require.NoError(t, err)

	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		httputil.WriteJSON(w, http.StatusOK, map[string]string{
			"status":  "healthy",
			"db":      "connected",
			"version": "v1.0.0",
		})
	}))

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusOK, rec.Code)
}

func TestOpenAPIValidation_UnknownRoute_PassesThrough(t *testing.T) {
	spec := loadHealthSpec(t)

	mw, err := httputil.OpenAPIValidation(spec)
	require.NoError(t, err)

	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	}))

	req := httptest.NewRequest(http.MethodGet, "/unknown", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusNotFound, rec.Code)
}

func TestOpenAPIValidation_RequestValidationFiresForMalformedBody(t *testing.T) {
	spec := loadBodyValidationSpec(t)

	mw, err := httputil.OpenAPIValidation(spec)
	require.NoError(t, err)

	calledNext := false
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calledNext = true
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodPost, "/echo", bytes.NewBufferString(`{}`))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.False(t, calledNext)
	assert.Equal(t, http.StatusUnprocessableEntity, rec.Code)
	assert.Contains(t, rec.Body.String(), `"detail":"validation failed"`)
	assert.Contains(t, rec.Body.String(), `"fields"`)
}

// TestOpenAPIValidation_ResponsePassedThroughUnmodified asserts that the middleware
// no longer buffers or validates the response — the handler's response reaches
// the original ResponseWriter directly. An incomplete response body that would
// previously have triggered a 500 now passes through unchanged.
func TestOpenAPIValidation_ResponsePassedThroughUnmodified(t *testing.T) {
	spec := loadHealthSpec(t)

	mw, err := httputil.OpenAPIValidation(spec)
	require.NoError(t, err)

	// Return a response body that is missing required fields — if response
	// validation were still active this would produce a 500. With it removed,
	// the handler's own 200 must reach the recorder unmodified.
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		httputil.WriteJSON(w, http.StatusOK, map[string]string{
			"status": "healthy",
		})
	}))

	req := httptest.NewRequest(http.MethodGet, "/health", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	// Middleware must not intercept or replace the response — 200 passes through.
	assert.Equal(t, http.StatusOK, rec.Code)
	assert.JSONEq(t, `{"status":"healthy"}`, rec.Body.String())
}
