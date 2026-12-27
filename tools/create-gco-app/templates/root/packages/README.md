# packages

The project's internal workspace packages. `packages/openapi/` holds the per-project OpenAPI specs; `create-gco-app`
writes it once the project has a component that serves an HTTP API, an HTTP worker or a Go service. A project of
websites, mobile apps and hosts of Durable Object classes alone has none.

The worker and D1 Dockerfiles copy this directory whole, so it always exists: this file keeps it in a project with no
package yet.
