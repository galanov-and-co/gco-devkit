package httputil

import "net/http"

// Middleware is a function that wraps an http.Handler.
type Middleware func(http.Handler) http.Handler

// Chain applies middleware to a handler in the order provided.
// The first middleware in the slice is the outermost (runs first on request).
func Chain(handler http.Handler, middlewares ...Middleware) http.Handler {
	for i := len(middlewares) - 1; i >= 0; i-- {
		handler = middlewares[i](handler)
	}

	return handler
}

// Group creates a sub-mux mounted under the given prefix with shared middleware.
// The setup function registers routes on the sub-mux using paths relative to the prefix.
func Group(mux *http.ServeMux, prefix string, setup func(sub *http.ServeMux), middlewares ...Middleware) {
	sub := http.NewServeMux()
	setup(sub)

	var handler http.Handler = sub
	for i := len(middlewares) - 1; i >= 0; i-- {
		handler = middlewares[i](handler)
	}

	mux.Handle(prefix+"/", http.StripPrefix(prefix, handler))
}
