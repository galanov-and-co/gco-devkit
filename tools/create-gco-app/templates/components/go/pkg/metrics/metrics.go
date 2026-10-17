// Package metrics serves the service's Prometheus metrics at /metrics: HTTP
// request counts and durations by route pattern, the Go runtime and process
// collectors, and each database pool's stats.
package metrics

import (
	"context"
	"net/http"
	"strings"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Unmatched is the route label of a request no route pattern matched, so an
// unknown path cannot add a series.
const Unmatched = "unmatched"

// Metrics holds the service's registry and its HTTP request metrics.
type Metrics struct {
	registry *prometheus.Registry
	requests *prometheus.CounterVec
	duration *prometheus.HistogramVec
}

// New returns a registry holding the Go runtime and process collectors and the
// HTTP request metrics.
func New() *Metrics {
	m := &Metrics{
		registry: prometheus.NewRegistry(),
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "http_requests_total",
			Help: "HTTP requests served, by route pattern, method and status code.",
		}, []string{"route", "method", "code"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name:    "http_request_duration_seconds",
			Help:    "HTTP request durations, by route pattern, method and status code.",
			Buckets: prometheus.DefBuckets,
		}, []string{"route", "method", "code"}),
	}

	m.registry.MustRegister(
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
		m.requests,
		m.duration,
	)

	return m
}

// Register adds a collector, such as NewPoolCollector's, to the registry.
func (m *Metrics) Register(c prometheus.Collector) error {
	return m.registry.Register(c) //nolint:wrapcheck // the registry's error names the clash
}

// Handler serves the registry in the Prometheus text format.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{Registry: m.registry})
}

// Instrument counts and times every request through next, labelled by the
// route pattern RecordRoute saw, or Unmatched.
func (m *Metrics) Instrument(next http.Handler) http.Handler {
	routeLabel := promhttp.WithLabelFromCtx("route", routeFromContext)
	instrumented := promhttp.InstrumentHandlerDuration(m.duration,
		promhttp.InstrumentHandlerCounter(m.requests, next, routeLabel), routeLabel)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx := context.WithValue(r.Context(), routeKey{}, &routeHolder{})
		instrumented.ServeHTTP(w, r.WithContext(ctx))
	})
}

// RecordRoute wraps a ServeMux so Instrument labels a request with the pattern
// the mux matched. A mux mounted under a prefix (by http.StripPrefix) passes
// that prefix, so the label is the pattern as the client sees it. With muxes
// nested, the innermost match is the label.
func RecordRoute(prefix string, mux *http.ServeMux) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mux.ServeHTTP(w, r)

		holder, ok := r.Context().Value(routeKey{}).(*routeHolder)
		if !ok || holder.route != "" || r.Pattern == "" {
			return
		}

		if method, path, found := strings.Cut(r.Pattern, " "); found {
			holder.route = method + " " + prefix + path
		} else {
			holder.route = prefix + r.Pattern
		}
	})
}

type routeKey struct{}

// routeHolder carries the matched pattern out of the mux: ServeMux sets
// r.Pattern on the request it was handed, which under StripPrefix is a copy
// Instrument never sees.
type routeHolder struct {
	route string
}

func routeFromContext(ctx context.Context) string {
	if holder, ok := ctx.Value(routeKey{}).(*routeHolder); ok && holder.route != "" {
		return holder.route
	}

	return Unmatched
}
