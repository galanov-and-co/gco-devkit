package httputil

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/apperr"
)

// ErrorResponse is the JSON error body for general (non-validation) errors.
type ErrorResponse struct {
	Error  string `json:"error"`
	Detail string `json:"detail,omitempty"`
}

// RequestValidationError is the JSON error body for 422 validation errors.
// Fields contains per-field validation messages keyed by dot-joined field paths.
type RequestValidationError struct {
	Error  string            `json:"error"`
	Detail string            `json:"detail,omitempty"`
	Fields map[string]string `json:"fields"`
}

// WriteError maps an error to the appropriate HTTP status and writes a JSON response.
// Validation errors (apperr.KindValidation) produce a RequestValidationError body;
// all other domain errors and unknown errors produce an ErrorResponse body.
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	var appErr *apperr.Error
	if errors.As(err, &appErr) {
		status := kindToStatus(appErr.Kind)
		slog.WarnContext(r.Context(), appErr.Message,
			slog.Int("status", status),
			slog.Any("error", appErr.Err),
		)

		if appErr.Kind == apperr.KindValidation {
			WriteJSON(w, status, RequestValidationError{
				Error:  http.StatusText(status),
				Detail: appErr.Message,
				Fields: appErr.Fields,
			})
		} else {
			WriteJSON(w, status, ErrorResponse{
				Error:  http.StatusText(status),
				Detail: appErr.Message,
			})
		}

		return
	}

	// Unknown error — log full detail, return generic 500.
	slog.ErrorContext(r.Context(), "unhandled error", slog.Any("error", err))
	WriteJSON(w, http.StatusInternalServerError, ErrorResponse{
		Error:  "Internal Server Error",
		Detail: "an unexpected error occurred",
	})
}

func kindToStatus(k apperr.Kind) int {
	switch k {
	case apperr.KindNotFound:
		return http.StatusNotFound
	case apperr.KindConflict:
		return http.StatusConflict
	case apperr.KindValidation:
		return http.StatusUnprocessableEntity
	case apperr.KindForbidden:
		return http.StatusForbidden
	default:
		return http.StatusInternalServerError
	}
}
