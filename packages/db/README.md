# Database migrations

`packages/db/supabase/` is the canonical Supabase project directory. Keep every
schema migration in `packages/db/supabase/migrations/`; do not add migrations to
the repository-root `supabase/` directory.

From the repository root, use:

- `bun run db:push` to push pending migrations to the linked Supabase project.
- `bun run db:reset` to rebuild the local Supabase database from migrations and
  the configured seed file.
- `bun run db:generate-types` to regenerate the TypeScript database types.

`bun run db:migrate` remains available as an alias for `bun run db:push`.

Before pushing migrations that were previously run through the Supabase SQL
editor or MCP, check the project's migration history and verify the resulting
schema. Direct SQL execution may not register a migration in the CLI history;
reconcile that history before pushing so an already-applied schema change is
not attempted a second time.
