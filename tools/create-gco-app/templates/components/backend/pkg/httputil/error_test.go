package httputil_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/apperr"
	"github.com/galanov-and-co/new-project-template/backend/api/pkg/httputil"
)

func TestWriteError_NotFound(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)

	httputil.WriteError(w, r, apperr.NotFound("project not found", nil))

	assert.Equal(t, http.StatusNotFound, w.Code)
	assert.JSONEq(t, `{"error":"Not Found","detail":"project not found"}`, w.Body.String())
}

func TestWriteError_Conflict(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/", http.NoBody)

	httputil.WriteError(w, r, apperr.Conflict("already exists", nil))

	assert.Equal(t, http.StatusConflict, w.Code)
	assert.JSONEq(t, `{"error":"Conflict","detail":"already exists"}`, w.Body.String())
}

func TestWriteError_Validation(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/", http.NoBody)

	fields := map[string]string{"name": "required"}
	httputil.WriteError(w, r, apperr.Validation(fields))

	assert.Equal(t, http.StatusUnprocessableEntity, w.Code)
	assert.JSONEq(t, `{"error":"Unprocessable Entity","detail":"validation failed","fields":{"name":"required"}}`, w.Body.String())
}

func TestWriteError_Forbidden(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)

	httputil.WriteError(w, r, apperr.Forbidden("not allowed"))

	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.JSONEq(t, `{"error":"Forbidden","detail":"not allowed"}`, w.Body.String())
}

func TestWriteError_Internal(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)

	httputil.WriteError(w, r, apperr.Internal("internal error", fmt.Errorf("db down")))

	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.JSONEq(t, `{"error":"Internal Server Error","detail":"internal error"}`, w.Body.String())
}

func TestWriteError_UnknownError(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodGet, "/", http.NoBody)

	httputil.WriteError(w, r, fmt.Errorf("something unexpected"))

	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.JSONEq(t, `{"error":"Internal Server Error","detail":"an unexpected error occurred"}`, w.Body.String())
}
