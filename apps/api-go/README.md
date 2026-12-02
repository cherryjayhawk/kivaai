# Kiva API (Go)

This is the active backend for the dashboard and widget. Root Turborepo development
uses this Go workspace. The Hono implementation in `apps/api` is retained for
historical reference and is excluded from the normal `dev`, `build`, and
`type-check` task names.

Run from the repository root:

```powershell
bun run dev:api
```

Or run Go directly from this directory:

```powershell
go run ./cmd/server
```

The server listens on `API_GO_PORT` (default `3002`). Dashboard and widget
requests should target that API URL. The entry point and route registration are
in `cmd/server/main.go`.

Widget session creation, chat, and Biteship shipping lookups require
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for their shared
sliding-window limits: 5 session creations per IP, 20 chat messages per
session, 60 area searches per session, and 10 shipping-rate lookups per
session per minute. If Upstash is not configured or cannot be reached, these
endpoints return `503` instead of bypassing the limits. For deployments behind
a reverse proxy, set `TRUSTED_PROXY_CIDRS` to that proxy's CIDR range so the
session limit uses the visitor IP from `X-Forwarded-For`; do not include client
networks. Loopback proxies are trusted automatically for local tunnels.
