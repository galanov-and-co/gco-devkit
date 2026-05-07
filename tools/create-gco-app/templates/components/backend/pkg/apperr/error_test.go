package apperr_test

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/apperr"
)

func TestNotFound(t *testing.T) {
	cause := fmt.Errorf("db: no rows")
	err := apperr.NotFound("project not found", cause)

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.Equal(t, apperr.KindNotFound, appErr.Kind)
	assert.Equal(t, "project not found", appErr.Error())
	assert.ErrorIs(t, err, cause)
}

func TestConflict(t *testing.T) {
	cause := fmt.Errorf("unique violation")
	err := apperr.Conflict("already exists", cause)

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.Equal(t, apperr.KindConflict, appErr.Kind)
	assert.Equal(t, "already exists", appErr.Error())
	assert.ErrorIs(t, err, cause)
}

func TestValidation(t *testing.T) {
	fields := map[string]string{
		"name":   "required",
		"status": "invalid value",
	}
	err := apperr.Validation(fields)

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.Equal(t, apperr.KindValidation, appErr.Kind)
	assert.Equal(t, "validation failed", appErr.Error())
	assert.Equal(t, fields, appErr.Fields)
	assert.NoError(t, appErr.Unwrap())
}

func TestForbidden(t *testing.T) {
	err := apperr.Forbidden("not allowed")

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.Equal(t, apperr.KindForbidden, appErr.Kind)
	assert.Equal(t, "not allowed", appErr.Error())
	assert.NoError(t, appErr.Unwrap())
}

func TestInternal(t *testing.T) {
	cause := fmt.Errorf("something broke")
	err := apperr.Internal("internal error", cause)

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.Equal(t, apperr.KindInternal, appErr.Kind)
	assert.Equal(t, "internal error", appErr.Error())
	assert.ErrorIs(t, err, cause)
}

func TestError_Unwrap(t *testing.T) {
	inner := fmt.Errorf("root cause")
	err := apperr.NotFound("not found", inner)

	assert.ErrorIs(t, err, inner)
}

func TestError_NilCause(t *testing.T) {
	err := apperr.NotFound("not found", nil)

	var appErr *apperr.Error
	require.ErrorAs(t, err, &appErr)
	assert.NoError(t, appErr.Unwrap())
}
