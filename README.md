# Night Watch

The [implementation plan](PLAN.md) covers the BYTE CITY preliminary problem. The database setup uses Drizzle and PostgreSQL with a pooled Neon connection.

## Database setup

1. Install Node.js 22.18 or later and run `npm ci`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` to the Neon PostgreSQL connection string. In a deployment, set the same environment variable through the host.
3. Run `npm run db:migrate` to apply the committed migrations.
4. Run `npm run db:check` to verify that the six application tables are accessible.

Application tables live in `night_watch`. Migration history lives in `night_watch_migrations`. To change the schema, edit [schema.ts](src/db/schema.ts), run `npm run db:generate`, review the generated SQL and run `npm run typecheck` before applying the migration.
