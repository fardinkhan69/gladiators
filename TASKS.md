# Night Watch — task breakdown (compressed to the remaining window)

Plan written at 19:10. Submissions lock at **22:00**. [PLAN.md](PLAN.md) remains the specification. This file cuts its scope to fit roughly 2 h 45 min and records the decisions made at 19:10.

## Decisions locked at 19:10

| Topic | Decision |
|---|---|
| Multiple matching rules | Final decision is the strongest one matched: DECLINE > HOLD > APPROVE. **Organizer clarification:** `reason_codes` lists the distinct reasons of only the matched rules whose decision equals the winning decision, in evaluation order (`matched_rules` still lists every matched rule). NONE is dropped unless it is the only reason. The default applies only when nothing matched. This logic lives in one function (`aggregate()`) so it can be changed quickly. |
| Rule compiler | Gemini Flash and Groq `openai/gpt-oss-120b`, both called through the Vercel AI SDK (`@ai-sdk/google` and `@ai-sdk/groq`) using `generateObject`. Both providers are called **concurrently** and the first output that validates wins. The deadline is 6 s from receipt. Model IDs come from environment variables. |
| State | The engine is in memory in one process and is the authority. Each committed event (payload, compiled rules, exact status and body) is written as **one INSERT** into `night_watch.events` before the reply. On restart, nights are rebuilt by replaying the journal through the same pure transition code, with no AI calls. The `accounts`, `holds`, `hold_hours` and `fraud_payees` tables are not used. |
| Hosting | Render free tier with Docker and one instance. Mitigation: an external pinger (UptimeRobot or cron-job.org) hits `/health` every 5 min from 22:00 on 10 Dec until 22:00 on 12 Dec, so the instance never sleeps. |
| Numbers | JS `number` with `Number.isSafeInteger` checks. `txn.amount_pct_of_monthly_avg` uses BigInt. The lossless JSON parser from PLAN.md is cut. |
| Other gaps in PLAN §10 | Adopted as written: gap algorithm, canonical-JSON duplicate identity (organizer clarification: only `received_at` may differ between duplicates), rule field scope, future `ref_seq` treated as a no-op. |

## Module map (target layout)

```
src/server.ts                 listen 0.0.0.0:$PORT, boot-time journal recovery, graceful shutdown
src/app.ts                    express app: GET /health, POST /decide (raw body → our own JSON.parse)
src/http/validate.ts          Zod schemas per event type → {ok, event} | {status:400, error}
src/rules/catalog.ts          single source: event paths, built-ins, 49 features (type set, key, filter, op, window, inclusive, empty)
src/rules/ast.ts              Condition types + flat-node ↔ tree conversion + validation (depth ≤5, acyclic)
src/rules/compile.ts          prompt builder (from catalog), provider race, cache by text, 422 path
src/rules/evaluate.ts         operators (strict types, missing sentinel), rule scan, stop, aggregate(), deps collection
src/history/features.ts       per-session indexed history + feature/built-in computation
src/bank/transition.ts        pure (state, event) → {response, newState}: credits, freeze, funds, rules, capacity, freeze action, holds, verdicts
src/sessions/coordinator.ts   per-session pending map, drain loop, gap timer, duplicate/409 logic, waiters
src/db/journal.ts             insertEvent(), loadAll() for recovery (reuses existing schema + 1 migration)
test/**                       vitest + supertest
Dockerfile
```

## Tasks

Effort is in minutes. **Lane** shows which tasks can run in parallel if teammates take lanes. **Skill** is the `.claude/skills` entry to load for that task.

### Phase 0 — scaffold and early deploy (19:15–19:35)

| # | Task | Lane | Effort | Skill | Done when |
|---|---|---|---|---|---|
| T0.1 | `npm i express zod ai @ai-sdk/google @ai-sdk/groq` plus dev dependencies `vitest supertest @types/express @types/supertest`. Add `start`, `test` and `dev` scripts. Node 22 runs the `.ts` files directly (type stripping), so there is no build step. | A | 5 | nodejs-backend-patterns | `npm test` runs and finds no tests |
| T0.2 | `app.ts` / `server.ts` with `/health` and a stub `/decide`. Bodies are read as raw text so MALFORMED_JSON can be controlled. | A | 10 | nodejs-backend-patterns | `curl /health` returns `{"status":"ok"}` |
| T0.3 | Dockerfile (node:22-slim, `npm ci --omit=dev`) and `.dockerignore`. Push the image and create the Render free web service with health path `/health` and the env vars set. | A | 15 | — | Public HTTPS `/health` returns 200. Cold-start time recorded. |
| T0.4 | Probe script: compile the N0 R-2 ruleset with each provider and print latency and output. | B | 10 | prompt-engineering-patterns | Both providers answer in under 5 s |

### Phase 1 — core modules, in parallel (19:35–20:40)

| # | Task | Lane | Effort | Skill | Done when |
|---|---|---|---|---|---|
| T1.1 | **Validation (V1–V3).** One Zod schema per type. Map errors to MISSING_FIELD (absent or null), INVALID_FIELD, UNKNOWN_TYPE and MALFORMED_JSON. Timestamp regex plus a real-calendar check for `+06:00`. `first_seen` key must be present, with a date or null. Memo is optional and nullable. UNKNOWN_SESSION and UNKNOWN_ACCOUNT are checked later in the coordinator. | A | 35 | typescript-advanced-types, vitest | Table test: one invalid field per case produces the exact code |
| T1.2 | **Catalog (F1–F3 manifest).** Event paths per type; the 8 built-ins; the 49 features as declarative rows `{types, key, filter, measure, window, includeCurrent, empty}`. | C | 20 | typescript-advanced-types | 49 feature keys exist and match PLAN §5 |
| T1.3 | **Features engine.** Per-session history with indexes keyed by account, customer, card, device and payee. Window `[ts−W, ts]`. Missing grouping key on the current event gives missing; inclusive rows count the current event; minutes-since is a floor; "latest" values follow the latest-event-then-field rule. Built-ins use Dhaka time. | C | 40 | vitest | A golden test for each row: qualifying, non-qualifying and empty cases, plus window boundaries |
| T1.4 | **Evaluator (R1–R3).** Strict operators with a MISSING sentinel. NFC and lowercase for `contains_any`. Sort by priority, then id by code point. Stop handling. `aggregate()` per the decision above. Dependencies are collected from all enabled rules and echoed as `facts`. | C | 30 | vitest | Operator truth tables pass; N0 R-2 against hand-written ASTs gives the seq-6 response |
| T1.5 | **Compiler (C1–C3).** Flat-node JSON schema for transport, then tree validation. The system prompt is generated from the catalog and contains the §1.7 conventions, the outcome words and N0 R-2 as a few-shot example. Temperature 0. Gemini and Groq race; output is validated; cache key is the text plus prompt revision. Unknown concepts compile to a `missing` leaf. Failure produces a 422 per RL §1.8. | B | 50 | prompt-engineering-patterns | Both N0 rulesets compile to the PLAN §4 golden trees, and 10 hand-written paraphrase rules pass |
| T1.6 | **Bank transition (B1–B4).** Pure function: credit; frozen decline; insufficient-funds decline; rules; capacity per Dhaka hour; freeze action; debit, reserve or internal credit; verdict release or capture; confirmed-fraud payee set. | D | 35 | vitest | The numeric ledger oracle in PLAN §6 passes |
| T1.7 | **Coordinator (Q1–Q3).** Per-session `pending: Map<seq, {payload, waiters}>` and a cursor. Duplicates use canonical JSON: a committed match replays the stored body, a mismatch returns 409. A seq below the cursor that was never committed returns STALE_SEQ. A single drain loop handles one event at a time and awaits compile, journal insert and publish. The gap timer starts when a valid higher seq is waiting; when it fires, the cursor skips to the lowest buffered seq. Different sessions are fully independent. | D | 45 | nodejs-backend-patterns, vitest (fake timers) | Reverse order 4/3, gap skip, duplicate-while-pending, and 409 tests pass |
| T1.8 | **Journal.** Migration adds `compiled_rules jsonb NULL` to `events`. The `sessions` row is inserted on start. `insertEvent` is awaited before the reply. `recover()` replays all events per session at boot. | D | 20 | — | Kill and restart mid-night; replies afterwards are byte-identical |

### Phase 2 — integration (20:40–21:15)

| # | Task | Effort | Done when |
|---|---|---|---|
| T2.1 | N0 replay harness: send `event` only, seq 4 before seq 3 concurrently, compare status and parsed body (explanation included). One mode uses the injected golden compiler and one uses live providers. | 15 | 7/7 responses exact |
| T2.2 | Burst test: 30 concurrent requests, shuffled, on one account, plus a second session with identical IDs. Compare with serial replay. | 15 | Identical responses and balances; max latency under 8 s |
| T2.3 | Fix failures, scored paths first. | 20 | Load the **systematic-debugging** skill on any failure |

### Phase 3 — deploy and verify (21:15–21:40)

| # | Task | Done when |
|---|---|---|
| T3.1 | Run migrations on Neon, deploy the final commit to Render, replay N0 live against the HTTPS URL with a fresh session ID. | 7/7 |
| T3.2 | Live burst plus a cold start after the free-tier sleep. Set up the 5-minute pinger. | Health returns within 90 s; burst max under 8 s |
| T3.3 | Record the commit SHA and timings in README. | — |

### Phase 4 — submit (21:40–22:00, hard stop)

T4.1 Record the explanation video (3–5 min: architecture, AI used only at compile, deterministic engine, ordering and ledger). T4.2 Check the GitHub repo is public or shared with the organizer account. T4.3 Submit the form: URL, repo and video. **No commits or redeploys after 22:00.**

## Cut if behind (in this order)

1. Journal recovery (T1.8). The service runs memory-only, accepting the risk of a restart.
2. Live burst on Render. Rely on the local burst test.
3. Paraphrase corpus beyond 10 rules.

Never cut: exact validation codes, ordering and the gap timer, duplicate replay, the ledger, and the N0 7/7 replay.
