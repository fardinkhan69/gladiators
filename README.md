# Night Watch

The [implementation plan](PLAN.md) covers the BYTE CITY preliminary problem. The database setup uses Drizzle and PostgreSQL with a pooled Neon connection.

## Database setup

1. Install Node.js 22.18 or later and run `npm ci`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` to the Neon PostgreSQL connection string. In a deployment, set the same environment variable through the host.
3. Run `npm run db:migrate` to apply the committed migrations.
4. Run `npm run db:check` to verify that the six application tables are accessible.

Application tables live in `night_watch`. Migration history lives in `night_watch_migrations`. To change the schema, edit [schema.ts](src/db/schema.ts), run `npm run db:generate`, review the generated SQL and run `npm run typecheck` before applying the migration.

## Running the service

```
npm ci
npm test                       # unit + Night 0 replay with a deterministic translator
npm run dev                    # local server on :3000 (reads .env)
node scripts/replay-n0.ts http://localhost:3000            # live Night 0 replay (fresh session id)
node --env-file=.env scripts/compile-corpus.ts             # live translation accuracy per provider
```

Environment: `DATABASE_URL` (PostgreSQL, required for the running service), `PORT`, and the rule compiler's LLM:

- **OpenAI-standard (default path):** `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL` (any `/chat/completions` API; if empty, `sk-or-…` keys go to OpenRouter, others to OpenAI). Switch providers by changing the key and base URL.
- The supplied configuration starts DeepSeek Flash on Tokens.bd immediately. Gemini Flash Lite can take over when the primary is slow or its concurrency limit is reached. Two more Tokens.bd keys (`openai2:`/`openai3:` at 2.5 s and 3 s) back up the primary; if the primary errors, every backup starts at once. Set the Tokens.bd and Google keys on the service host to reproduce this configuration.
- `COMPILE_BUDGET_MS=6500` reserves time for the journal and HTTP response within the grader's eight-second limit. `COMPILE_CHUNK=3` groups up to three new rule texts in each provider request.
- `LLM_POOL` (optional, overrides `LLM_MODEL`): comma list of `openai:<model>` / `openai2:<model>` (key `LLM_API_KEY_2`, optional `LLM_BASE_URL_2`) / `openai3:<model>` … / `google:<model>` / `groq:<model>`, `@<ms>` = start as a delayed hedge. `google:`/`groq:` need `GOOGLE_GENERATIVE_AI_API_KEY` / `GROQ_API_KEY`.

## Deploy (Render, Docker)

1. New → Web Service → this repo, runtime **Docker**, region **Ohio** (Neon is us-east-2), one instance.
2. Health check path `/health`. Set the environment variables above (not `PORT`; Render sets it).
3. Before the first deploy: `npm run db:migrate` against the Neon URL.
4. Keep it awake for the whole evaluation: an external monitor (UptimeRobot / cron-job.org) GETs `/health` every 5 minutes.
5. Smoke: `node scripts/replay-n0.ts https://<service>.onrender.com` → `ALL 7 OK`.

## Architecture in one paragraph

`POST /decide` → strict validator (exact 400 codes) → per-night coordinator (pending map keyed by seq, one drain loop, gap timer, duplicate/409 by canonical JSON, ignoring `received_at`) → START/UPDATE compile the English rules once per text through a hedged LLM pool into a JSON condition tree (cached) → every other event runs a pure deterministic transition (`src/engine`): credits, frozen/funds gates, rule scan with strict operators, hold capacity per Dhaka hour, freeze, ledger effects, analyst verdicts. The coordinator commits consecutive ready events for each night in one PostgreSQL write before releasing their replies. After a failed write, a retry reloads that night from its journal. Startup replays the journal before opening the HTTP listener.
