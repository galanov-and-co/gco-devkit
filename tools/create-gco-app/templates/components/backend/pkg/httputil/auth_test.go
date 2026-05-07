package httputil_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/httputil"
)

func TestAuthMiddleware_MissingToken(t *testing.T) {
	handler := httputil.AuthMiddleware()(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusUnauthorized, rec.Code)
}

func TestAuthMiddleware_ValidBearerToken(t *testing.T) {
	var gotClaims httputil.Claims
	var ok bool

	handler := httputil.AuthMiddleware()(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		gotClaims, ok = httputil.ClaimsFromContext(r.Context())
	}))

	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	req.Header.Set("Authorization", "Bearer test-token")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.True(t, ok)
	assert.Equal(t, "placeholder", gotClaims.Subject)
}

func TestAuthMiddleware_InvalidAuthHeader(t *testing.T) {
	handler := httputil.AuthMiddleware()(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	req.Header.Set("Authorization", "Basic dXNlcjpwYXNz")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)

	assert.Equal(t, http.StatusUnauthorized, rec.Code)
}

func TestClaimsFromContext_Missing(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/", http.NoBody)
	_, ok := httputil.ClaimsFromContext(req.Context())
	assert.False(t, ok)
}
