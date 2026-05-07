package health

import (
	"context"
	"fmt"

	"github.com/galanov-and-co/new-project-template/backend/api/modules/health/internal"
	"github.com/galanov-and-co/new-project-template/backend/api/pkg/api"
)

// DBPinger is the minimal interface for pinging a database connection.
// Implemented by *pgxpool.Pool and similar types.
type DBPinger interface {
	Ping(ctx context.Context) error
}

// NewDatabaseChecker returns a Checker that reports database connectivity.
// Name()="database", Critical()=true.
func NewDatabaseChecker(pinger DBPinger) Checker {
	return internal.NewDatabaseChecker(pinger)
}

// healthHandler is a private interface satisfied by *internal.Handler.
// It allows injecting test doubles that return errors.
type healthHandler interface {
	GetHealth(ctx context.Context, req api.GetHealthRequestObject) (api.GetHealthResponseObject, error)
}

// Module is the health check module.
type Module struct {
	svc *internal.Service
	h   healthHandler
}

// Deps holds the dependencies for the health module.
type Deps struct {
	Checkers []Checker
	Version  string
}

// New creates a new health module with the given dependencies.
func New(deps Deps) *Module {
	// Convert []health.Checker to []internal.Checker (structurally compatible).
	checkers := make([]internal.Checker, len(deps.Checkers))
	for i, c := range deps.Checkers {
		checkers[i] = c
	}
	svc := internal.NewService(checkers, deps.Version)
	h := internal.NewHandler(svc)

	return &Module{svc: svc, h: h}
}

// GetHealth implements api.StrictServerInterface, delegating to the internal handler.
func (m *Module) GetHealth(ctx context.Context, req api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	resp, err := m.h.GetHealth(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("health check: %w", err)
	}

	return resp, nil
}

// SetShuttingDown signals the module that the application is shutting down.
// The health endpoint will return 503 after this is called.
func (m *Module) SetShuttingDown() {
	m.svc.SetShuttingDown()
}
