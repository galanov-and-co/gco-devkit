// Package apperr provides domain error types that are HTTP-unaware.
// The httputil package maps these to HTTP responses.
package apperr

// Kind classifies domain errors.
type Kind int

const (
	KindNotFound     Kind = iota + 1 // 404
	KindConflict                     // 409
	KindValidation                   // 422
	KindForbidden                    // 403
	KindInternal                     // 500
	KindUnavailable                  // 503
	KindUnauthorized                 // 401
)

// Error is the domain error type carrying a Kind, user-facing message,
// optional wrapped cause, and optional per-field validation errors.
type Error struct {
	Kind    Kind
	Message string
	Err     error
	Fields  map[string]string
}

// Error returns the user-facing message.
func (e *Error) Error() string { return e.Message }

// Unwrap returns the wrapped cause for errors.As/errors.Is.
func (e *Error) Unwrap() error { return e.Err }

// NotFound creates a KindNotFound error.
func NotFound(msg string, err error) error {
	return &Error{Kind: KindNotFound, Message: msg, Err: err}
}

// Conflict creates a KindConflict error.
func Conflict(msg string, err error) error {
	return &Error{Kind: KindConflict, Message: msg, Err: err}
}

// Validation creates a KindValidation error with per-field details.
func Validation(fields map[string]string) error {
	return &Error{Kind: KindValidation, Message: "validation failed", Fields: fields}
}

// Forbidden creates a KindForbidden error.
func Forbidden(msg string) error {
	return &Error{Kind: KindForbidden, Message: msg}
}

// Internal creates a KindInternal error.
func Internal(msg string, err error) error {
	return &Error{Kind: KindInternal, Message: msg, Err: err}
}

// Unavailable creates a KindUnavailable error: the service cannot answer now,
// and the caller may retry (a full request cap, no database connection in time).
func Unavailable(msg string, err error) error {
	return &Error{Kind: KindUnavailable, Message: msg, Err: err}
}

// Unauthorized creates a KindUnauthorized error: the request carries no
// credentials the service accepts. err is the cause, logged and never rendered.
func Unauthorized(msg string, err error) error {
	return &Error{Kind: KindUnauthorized, Message: msg, Err: err}
}
