// Package httputil provides HTTP helpers for JSON encoding/decoding,
// error response mapping, middleware chaining, and request validation.
package httputil

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
)

// WriteJSON encodes v as JSON and writes it to w with the given status code.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)

	if err := json.NewEncoder(w).Encode(v); err != nil {
		// Headers already sent — log the failure since http.Error would be a no-op.
		slog.Error("failed to encode JSON response", slog.Any("error", err))
	}
}

// DecodeJSON reads the request body as JSON into dst.
// Returns an error suitable for passing to WriteError if decoding fails.
func DecodeJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return fmt.Errorf("empty request body")
	}

	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()

	if err := dec.Decode(dst); err != nil {
		return fmt.Errorf("decode json: %w", err)
	}

	return nil
}
