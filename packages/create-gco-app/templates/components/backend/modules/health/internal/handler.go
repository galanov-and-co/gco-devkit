package internal

import (
	"context"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/api"
)

// HealthChecker abstracts the service layer for testing.
type HealthChecker interface {
	Check(ctx context.Context, verbose bool) CheckResult
}

// Handler handles health check requests using the strict server interface.
type Handler struct {
	checker HealthChecker
}

// NewHandler creates a new health handler.
func NewHandler(checker HealthChecker) *Handler {
	return &Handler{checker: checker}
}

// GetHealth implements api.StrictServerInterface for health checks.
func (h *Handler) GetHealth(ctx context.Context, req api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	verbose := req.Params.Verbose != nil && *req.Params.Verbose == api.True

	result := h.checker.Check(ctx, verbose)

	var deps *map[string]api.HealthDependency
	if result.Dependencies != nil {
		m := make(map[string]api.HealthDependency, len(result.Dependencies))
		for name, dep := range result.Dependencies {
			m[name] = api.HealthDependency{
				Critical: dep.Critical,
				Status:   api.HealthDependencyStatus(dep.Status),
			}
		}
		deps = &m
	}

	body := api.HealthResponse{
		Status:       api.HealthResponseStatus(result.Status),
		Version:      result.Version,
		Dependencies: deps,
	}

	if result.Status == StatusUnhealthy {
		return api.GetHealth503JSONResponse(body), nil
	}

	return api.GetHealth200JSONResponse(body), nil
}
