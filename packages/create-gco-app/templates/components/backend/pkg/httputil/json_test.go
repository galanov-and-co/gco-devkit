package httputil_test

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/httputil"
)

func TestWriteJSON(t *testing.T) {
	w := httptest.NewRecorder()
	data := map[string]string{"key": "value"}

	httputil.WriteJSON(w, http.StatusOK, data)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "application/json", w.Header().Get("Content-Type"))
	assert.JSONEq(t, `{"key":"value"}`, w.Body.String())
}

func TestWriteJSON_CustomStatus(t *testing.T) {
	w := httptest.NewRecorder()

	httputil.WriteJSON(w, http.StatusCreated, map[string]int{"id": 1})

	assert.Equal(t, http.StatusCreated, w.Code)
}

func TestWriteJSON_EncodeErrorDoesNotPanic(t *testing.T) {
	w := httptest.NewRecorder()

	assert.NotPanics(t, func() {
		// Channels cannot be JSON-encoded and force the error branch.
		httputil.WriteJSON(w, http.StatusOK, map[string]any{"bad": make(chan int)})
	})

	assert.Equal(t, http.StatusOK, w.Code)
}

func TestDecodeJSON_Valid(t *testing.T) {
	body := strings.NewReader(`{"name":"test"}`)
	r := httptest.NewRequest(http.MethodPost, "/", body)

	var dst struct {
		Name string `json:"name"`
	}

	err := httputil.DecodeJSON(r, &dst)
	require.NoError(t, err)
	assert.Equal(t, "test", dst.Name)
}

func TestDecodeJSON_InvalidJSON(t *testing.T) {
	body := strings.NewReader(`not json`)
	r := httptest.NewRequest(http.MethodPost, "/", body)

	var dst struct{}

	err := httputil.DecodeJSON(r, &dst)
	assert.Error(t, err)
}

func TestDecodeJSON_UnknownFields(t *testing.T) {
	body := strings.NewReader(`{"unknown":"field"}`)
	r := httptest.NewRequest(http.MethodPost, "/", body)

	var dst struct {
		Name string `json:"name"`
	}

	err := httputil.DecodeJSON(r, &dst)
	assert.Error(t, err)
}

func TestDecodeJSON_NilBody(t *testing.T) {
	r := httptest.NewRequest(http.MethodPost, "/", http.NoBody)
	r.Body = nil

	var dst struct{}

	err := httputil.DecodeJSON(r, &dst)
	assert.Error(t, err)
}
