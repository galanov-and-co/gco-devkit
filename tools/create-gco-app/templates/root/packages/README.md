# packages

The project's internal workspace packages. `packages/openapi/` holds the per-project OpenAPI specs; `create-gco-app`
writes it once the project has a component that serves an HTTP API, an HTTP worker or a Go service. A project of
websites, mobile apps and hosts of Durable Object classes alone has none. `packages/ui-library/` holds the components,
styles and fonts the project's websites share; it comes with the first website.

The worker and D1 Dockerfiles copy this directory whole, so it always exists: this file keeps it in a project with no
package yet.
