# Night Watch

Night Watch is our API for the BYTE CITY AI Hackathon (RUET CSE Fest 2K27) Mission 01 preliminary. It takes a bank's fraud rules written in plain English, has an LLM translate them into a strict JSON condition language, and evaluates every transaction event with a deterministic engine. Endpoints: `GET /health` and `POST /decide`.

## Live service

- Base URL: https://gladiators-63gc.onrender.com
- Health check: `GET /health` returns `200 {"status":"ok"}`
- The deployed commit hash is given in the submission form.

## Tech stack

| Layer | Choice |
|---|---|
| Runtime | Node.js 22.18+, TypeScript run directly via Node's type stripping (no build step) |
| HTTP | Express 5 |
| Validation | Zod 4, with our own JSON parsing for exact error codes and safe integers |
| Storage | PostgreSQL on Neon, through `pg` and Drizzle ORM / drizzle-kit migrations |
| LLM access | OpenAI-standard `/chat/completions` over native `fetch`; Vercel AI SDK (`ai`, `@ai-sdk/google`, `@ai-sdk/groq`) for Gemini and Groq |
| Tests | Vitest and Supertest |
| Hosting | Docker on Render (one instance), with an external `/health` monitor so the instance stays awake |

## How AI is used in the service

AI is used in one place only: compiling rules. When a `SESSION_START` or `RULES_UPDATE` arrives, each new English rule text is sent to an LLM with a system prompt generated from the published fact catalogue ([compile.ts](src/rules/compile.ts)). The model returns a JSON condition tree, which is checked against a schema and the known fact names, then cached by exact text. Every decision after that (rule matching, holds, freezes, balances) is computed deterministically in [src/engine](src/engine) with no AI calls. Restart recovery also replays stored compiled rules without calling an LLM.

Models in the deployed pool (first valid answer wins, overall budget 6.5 s):

| Order | Model | Provider | When it starts |
|---|---|---|---|
| 1 | `deepseek-ai/deepseek-v4.1-flash-1017` | Tokens.bd (OpenAI-compatible API) | immediately |
| 2 | `gemini-3.5-flash-lite` | Google Gemini API | after 0.8 s |
| 3 | `gemini-flash-lite-latest` | Google Gemini API | after 1.8 s |
| 4–5 | `deepseek-ai/deepseek-v4.1-flash-1017` on two backup keys | Tokens.bd | after 2.5 s and 3 s |

If the primary fails, every backup starts at once. The code also supports Groq (`openai/gpt-oss-120b` was evaluated) and OpenRouter or any other OpenAI-compatible endpoint; these are optional and not in the deployed pool.

## AI coding assistants

As the rulebook requires, we disclose the AI assistants used while building this project. Every team member can explain the submitted code.

- **Claude Code** (Anthropic, Claude Opus 5.5), VS Code extension: planning, implementation, tests and documentation.
- **ChatGPT** (OpenAI): used by teammates for coding help.
- **Google Gemini**: used by teammates for coding help.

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
5. Smoke: `node scripts/replay-n0.ts https://gladiators-63gc.onrender.com` → `ALL 7 OK`.

## Architecture in one paragraph

`POST /decide` → strict validator (exact 400 codes) → per-night coordinator (pending map keyed by seq, one drain loop, gap timer, duplicate/409 by canonical JSON, ignoring `received_at`) → START/UPDATE compile the English rules once per text through a hedged LLM pool into a JSON condition tree (cached) → every other event runs a pure deterministic transition (`src/engine`): credits, frozen/funds gates, rule scan with strict operators, hold capacity per Dhaka hour, freeze, ledger effects, analyst verdicts. The coordinator commits consecutive ready events for each night in one PostgreSQL write before releasing their replies. After a failed write, a retry reloads that night from its journal. Startup replays the journal before opening the HTTP listener.

## Documents

- [PLAN.md](PLAN.md): the full implementation plan and specification notes written during the round.
- [TASKS.md](TASKS.md): the task breakdown and the decisions locked during the round, including the organizer clarifications.
- [problem_set/](problem_set): the problem statement, rule language and Night 0 sample provided by the organizers.

## Credits

Open-source libraries: [Express](https://expressjs.com), [Zod](https://zod.dev), [node-postgres (`pg`)](https://node-postgres.com), [Drizzle ORM and drizzle-kit](https://orm.drizzle.team), [Vercel AI SDK](https://ai-sdk.dev) (`ai`, `@ai-sdk/google`, `@ai-sdk/groq`), [TypeScript](https://www.typescriptlang.org), [Vitest](https://vitest.dev), [Supertest](https://github.com/ladjs/supertest) and the `@types/*` packages from DefinitelyTyped.

Models and APIs: DeepSeek V4.1 Flash served by [Tokens.bd](https://tokens.bd); Google Gemini Flash Lite via the Gemini API; optional support for Groq (`openai/gpt-oss-120b`) and [OpenRouter](https://openrouter.ai).

Services: [Neon](https://neon.tech) (PostgreSQL), [Render](https://render.com) (hosting), UptimeRobot / cron-job.org (uptime pings).

Problem statement, rule language and Night 0 fixtures: BYTE CITY AI Hackathon organizers, Department of CSE, RUET.
