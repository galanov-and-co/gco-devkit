// Package health exports internals for use in external test files only.
package health

import (
	"context"

	"github.com/galanov-and-co/new-project-template/backend/api/modules/health/internal"
	"github.com/galanov-and-co/new-project-template/backend/api/pkg/api"
)

// DependencyResult is the exported alias for tests.
type DependencyResult = internal.DependencyResult

// CheckResult is the exported alias for tests.
type CheckResult = internal.CheckResult

// NewWithHandler constructs a Module with a custom healthHandler, for testing the facade error path.
func NewWithHandler(checkers []internal.Checker, version string, h func(context.Context, api.GetHealthRequestObject) (api.GetHealthResponseObject, error)) *Module {
	svc := internal.NewService(checkers, version)
	return &Module{svc: svc, h: healthHandlerFunc(h)}
}

type healthHandlerFunc func(context.Context, api.GetHealthRequestObject) (api.GetHealthResponseObject, error)

func (f healthHandlerFunc) GetHealth(ctx context.Context, req api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	return f(ctx, req)
}
