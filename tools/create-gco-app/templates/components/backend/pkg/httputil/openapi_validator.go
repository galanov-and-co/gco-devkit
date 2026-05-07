package httputil

import (
	"fmt"
	"net/http"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers/gorillamux"

	"github.com/galanov-and-co/new-project-template/backend/api/pkg/apperr"
)

// OpenAPIValidation returns middleware that validates incoming requests against
// the provided OpenAPI spec. Invalid requests are rejected with 422.
// Response conformance is verified by the CI contract suite, not at runtime.
func OpenAPIValidation(doc *openapi3.T) (Middleware, error) {
	router, err := gorillamux.NewRouter(doc)
	if err != nil {
		return nil, fmt.Errorf("building OpenAPI router: %w", err)
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			route, pathParams, err := router.FindRoute(r)
			if err != nil {
				// Route not in spec — let it pass through to the mux (may be 404).
				next.ServeHTTP(w, r)
				return
			}

			requestInput := &openapi3filter.RequestValidationInput{
				Request:    r,
				PathParams: pathParams,
				Route:      route,
				Options: &openapi3filter.Options{
					AuthenticationFunc: openapi3filter.NoopAuthenticationFunc,
				},
			}

			if err := openapi3filter.ValidateRequest(r.Context(), requestInput); err != nil {
				WriteError(w, r, mapOpenAPIValidationError(err))
				return
			}

			next.ServeHTTP(w, r)
		})
	}, nil
}

func mapOpenAPIValidationError(err error) error {
	fields := map[string]string{
		"request": err.Error(),
	}

	return apperr.Validation(fields)
}
