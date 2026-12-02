# Legacy Hono backend

This implementation remains in the repository for historical reference. It is
not the active Kiva backend. The dashboard, widget, local development, and
release path use the Go API in `apps/api-go`.

Its package scripts are prefixed with `legacy:` so Turborepo does not start or
build this implementation as part of normal workspace commands. Do not add new
application features here; implement backend changes in `apps/api-go`.
