# Night Watch implementation plan

**Review status** — Planning only. The deliverable after review is a public synchronous HTTPS service with two routes. The design below uses AI once per uncached English compilation and deterministic TypeScript for every event decision. The acceptance criteria describe future work.

## 1. Evidence, scoring and delivery order

The local sources are the [problem statement](problem_set/Night_Watch_Problem_Statement.pdf) (PS, 17 pages), the [rule language](problem_set/Night_Watch_Rule_Language.pdf) (RL, 16 pages) and the [Night 0 fixture](problem_set/Night_Watch_Night_0.json) (N0, P-03, path `main`). PS §§5–12 govern the wire, sequencing, ledger and scoring. RL §§1–2 govern translation, evaluation and feature meanings. N0 supplies exact practice responses and one delivery wave. The stack and persistence design come from the team brief. Choices marked **provisional** in §10 have no complete official oracle in these files.

| Graded dimension | Marks | Implementation task and acceptance evidence |
|---|---:|---|
| Facts & features | 18 | F1–F3 in §5. Test each published spelling and window, its key, empty history, current-event policy, pre-update history and echoed value. |
| Rule engine | 14 | C1–C3 and R1–R3 in §4. Published ASTs, operator truth tables, sorted matches, stop, defaults, precise reason/action/fact output. |
| Concurrency | 12 | Q1–Q3 in §7. Rush of about 30 simultaneous requests against the same account and across accounts. Compare to serial execution by seq. |
| Out-of-order handling | 12 | Q2. Reversed arrivals, real missing slots, late copies, timer races and synchronous waiters. |
| Consequences (Taka) | 12 | B1–B4 in §6 with genuine decision-dependent follow-ups and full state evolution. |
| Ledger | 10 | B1–B4. Exact balances at each event, including reservations, captures, releases and both legs of an internal transfer. |
| Idempotency | 9 | Q1/Q3. Store the original status and body, replay across rules, verdicts, session end and restarts. Exercise 409s and cached 422s. |
| Validation | 7 | V1–V3 in §3. One-invalidity fixtures for every error, no state or slot consumed by 400. |
| Isolation | 6 | Q1/Q3 and storage in §8. Interleave identical customer, account, payee, rule version and seq identifiers across nights with different results. |
| **Total** | **100** | Hidden nights only. No live grader, reruns or leaderboard. Night 0 is one integration oracle. |

PS §11 compares individual fields. Each check belongs to one dimension and ordinary dimension marks scale with the fraction passed. Checks include status/error code, decision, ordered reasons, ordered matches, actions, balance and each fact value. English compilation has downstream effects across dimensions. Each night is graded on its own path conditional on our prior answers. A missed attack may cause a later attack. Duplicates must repeat **our** first response. The grader owns the branching and labels.

For fraud nights, saved Taka = fraud amount held or declined minus 1.5 × legitimate amount held or declined. The consequence score is 12 × the mean of each fraud night's ratio to reference saved, clamped to [0,1]. Following the reference earns full credit even when it misses fraud. Blanket declines score zero. Ranking is by total marks, then total Taka saved, then explanation video. A timeout fails every check on that event and has no money effect for scoring. Test the arithmetic separately with synthetic labels, including a legitimate hold. Keep scoring and attack generation out of the API.

### Four-hour build plan after approval

These are suggested allocations inside the official 10 December 2026, 18:00–22:00 Bangladesh time build window. The dependency path is contract → ordered state transition → engine/ledger integration → deployed replay. Start the two external dependency checks early so latency failures surface while there is time to act.

| Phase / time budget | Work and dependencies | Exit criterion |
|---|---|---|
| 0 · 0–20 min | Agree on §10 assumptions, establish fixture replay and failing contract tests. Prepare TypeScript/Express entry, Docker build and initial health route. Probe real Gemini compilation of R-2 and one Neon transaction from the intended Render region. | Health reachable, measured cold/warm timings, N0 inputs and expected responses loaded separately. If dependencies are slow, address region, pooling, prompt size or model latency immediately. |
| 1 · 20–65 min | Implement V1–V3, session/account/journal schema and Q1/Q2. Start at seq 1, make straight-through ACK, credit and replay work through HTTP. | Atomic persisted credit, invalid/corrected same seq, duplicate and reversed-wave tests pass across two sessions. Docker health smoke passes. |
| 2 · 65–135 min | Implement C1–C3, R1–R3 and F1–F3 using shared catalog. Build direct evaluator goldens independently of live AI, then exercise live compilation. | Both N0 wordings compile to the published meanings. Every catalog row has a case and every operator has a strict/missing test. Default and all-enabled fact echo pass. |
| 3 · 135–180 min | Wire B1–B4, capacity and verdicts to Q3 transactions. Finish update/failure/recovery paths. | Exact N0 seven-response replay, freeze/funds gates, internal transfers, concurrent holds, 422 and restart tests pass. |
| 4 · 180–220 min | Run §9 hidden-style matrix, load and deadline tests against Docker and Render/Neon, with overlapping compiles and nights. Fix failures in scored paths first. | Deterministic serial and burst runs agree, no duplicate writes, measured maximum request time below 8 s for tested loads and cold readiness within 90 s. Record timings and residual risks. |
| 5 · 220–240 min | Verify final image/commit, service access, repository sharing, explanation video and form. Reserve time for one final deployed run. | Submit all three items before 22:00. Keep the deployed revision available through 12 December 22:00 Bangladesh time. |

If time compresses, keep the early public smoke, N0, complete keyword coverage, strict operator tests, durable seq/ledger transaction and burst test. Defer optional query optimization, dashboards and polish. One correct event transaction supports most scoring dimensions.

## 2. Architecture and repository layout

Run one Express process in one Docker container on **one Render web instance**. A session coordinator owns an ordered pending map and a single drain loop per session. Requests for different sessions progress independently. Drizzle and a small pooled PostgreSQL connection set to Neon store authoritative state. Cache active compiled rules, pre-indexed history and recent committed replies in memory. The event journal permits cache reconstruction without replaying the AI or applying ledger effects twice. Use a Drizzle-compatible PostgreSQL driver with a real same-connection database transaction for all writes in one event. Verify rollback on the actual chosen driver before integrating it.

| Planned path | Responsibility |
|---|---|
| `src/server.ts`, `src/app.ts` | Bind the environment port on all interfaces, startup/readiness and shutdown. Export an unbound Express app for Supertest. |
| `src/http/{decide,validation,responses}.ts` | Parse JSON with exact error mapping, discriminated Zod input, synchronous response serialization and deterministic explanations. |
| `src/rules/{catalog,ast,compile,evaluate}.ts` | One vocabulary for prompts and lookup, typed JSON AST, Vercel AI SDK/Gemini Flash boundary, pure comparison and ordered rule evaluation. |
| `src/history/{index,features}.ts` | Per-session immutable input to evaluation, key/time lookups, missing sentinel, 8 built-ins and all historical features. |
| `src/bank/{transition,verdict}.ts` | Produce a response and state changes from a snapshot. Handle gates, two-sided money moves, capacity, freezes, verdicts. |
| `src/sessions/{coordinator,recovery}.ts` | Pending seqs, waiters, monotonic gap timer, mutex/drain owner, load on demand, cache publication after commit. |
| `src/db/{schema,repository}.ts`, `drizzle/` | Composite keys, migration and transaction boundary, committed-response lookup and history load. |
| `test/{contract,compiler,engine,features,ledger,ordering,replay,load}/` | Pure Vitest suites, fake clock and provider, Supertest HTTP suites, real PostgreSQL tests, opt-in live compiler and deployed replay. |
| `Dockerfile`, `.dockerignore`, lockfile | Reproducible multi-stage build, runtime dependencies and production start command. |

**Request path.** Parse and check structure → resolve session/validate known accounts → inspect committed/pending seq identity → enqueue and await this seq → process next eligible seq against committed state → atomically commit outcome, response and next cursor → publish cache → answer all waiters. A first start creates the session in its own transaction. The precise duplicate/validation precedence for ambiguous collisions is in §10. Compile start/update outside any database transaction while retaining that seq's place in the session. Buffer later requests without holding their HTTP handler under a lock.

## 3. Wire contract and validation (V1–V3, PS §§5–8)

**V1 — Routes and response shapes.** `GET /health` returns HTTP 200 JSON `{"status":"ok"}` within the readiness deadline. `POST /decide` accepts a single JSON object of any listed event type and returns that event's result in the same HTTP request. No callbacks or polling. On success, HTTP 200. Ordinary non-money response exactly `{"decision":"ACK","reason_codes":["NONE"],"matched_rules":[],"actions":[]}`. Start and update use this only on successful compilation. Every money response includes `decision`, `reason_codes`, `matched_rules`, `actions`, integer available `balance_after` of the source/event account and a faithful human-readable `explanation` (required, unscored). Responses that reached the engine include `facts` per F1. For other responses choose omission of `facts`. Omit `balance_after` on non-money events. The grader permits null for that balance and {} for bypassed facts. Use exact uppercase enum spellings, JSON content type, arrays even when empty. Test every event class, JSON parse failures, each bypass and exact error-only envelopes.

**V2 — Input.** All events carry string `session_id`, positive integer `seq`, string `type`, `ts` and `received_at`. Strict real calendar/time values formatted `YYYY-MM-DDTHH:MM:SS+06:00` with whole seconds. Event time strictly increases with seq. Arrival timestamp is never earlier than event time and need not increase with seq. Evaluate on `ts` and schedule gaps on elapsed process time. Ignore unlisted input fields for business logic. Zod must preserve the difference between absent, explicit null, false, zero and empty string. Keep original parsed JSON separately for identity. No coercion, truthiness-based required checks or rules that use receipt time. Do not reject a buffered event merely because its predecessor has not arrived.

| Type | Required type-specific input | Handler test in addition to common V1/V2 checks |
|---|---|---|
| SESSION_START | `config` | Seq 1 alone initializes every opening balance, policy, clocks and rules. |
| RULES_UPDATE | `rules` | Complete replacement affects following seq only, even with an earlier HTTP arrival. |
| SESSION_END | none | Plain ACK, retain replay capability. |
| LOGIN | customer, device_id, geo, success | Both boolean values accepted, update appropriate histories. |
| DEVICE_CHANGE | customer, old_device_id, new_device_id | Latest device-change ID/time. |
| SIM_SWAP | customer | Latest swap time by customer. |
| PASSWORD_RESET | customer, device_id, method | Open-string method round-trips unchanged. |
| BENEFICIARY_ADD | customer, beneficiary | Latest add keyed by customer AND beneficiary account. |
| TRANSFER | customer, account_id, amount, rail, device_id, geo, counterparty | Optional nullable memo. External and INTERNAL paths. |
| MFS_CASHOUT | customer, account_id, amount, agent_id, geo | Optional nullable memo. No specified device_id. |
| CARD_TXN | customer, account_id, amount, card_id, merchant, entry_mode | Online/POS and non-applicable geo. |
| BILL_PAY | customer, account_id, amount, biller_category | Free category string. |
| SALARY_CREDIT | customer, account_id, amount, source | Credit even if frozen. |
| REMITTANCE_IN | customer, account_id, amount, source_country | Credit even if frozen. |
| ANALYST_VERDICT | ref_seq, verdict | Integer reference within this night's namespace, FRAUD or LEGIT. A missing/future target has no money effect. |

Validate the declared nested structure and types for each row. Parameterize deleting, nulling and mistyping required properties at both levels. Optional memo may be omitted, null or a string including empty, Bangla/Banglish or mixed script. Memo and all customer/merchant/payee strings are data. Keep free text verbatim.

- Customer requires `id`, `segment` (STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY, GENERAL), `age_band` ("18-25", "26-35", "36-45", "46-59", "60+"), integer `account_age_days`, `last_active_days`, `avg_monthly_out` (can be 0), string `home_geo`. Profiles stay fixed within a night. Each customer has one account. Account ownership and profile stability are input guarantees. Avoid speculative validation on naming prefixes or a hard-coded catalog of cities, names, banks or categories.
- `counterparty` requires strings `account_id`, `bank`, `name` and the **key** `first_seen` whose value is a real YYYY-MM-DD date or null. `beneficiary` requires `account_id`, `bank`, `name`. `merchant` requires `id`, `category`, `country`, all strings. Key absent versus null for `first_seen` is a mandatory paired test.
- `amount` is a positive whole number of Taka. Integer does not mean 32-bit. `rail` is NPSB/BEFTN/RTGS/INTERNAL. INTERNAL targets another configured A- account. External targets need no local balance. `entry_mode` is ONLINE/POS. `success` is boolean. Identifiers, geo, method, source, source_country, biller_category and other text columns are strings. Test bad rail, amount 0/negative/fraction/string, leap dates, wrong offsets and valid arbitrary method/category values.
- `config` requires `night_start`, `night_end` timestamps, integer `hold_capacity_per_hour`, integer `gap_timeout_ms` (1500 in graded nights), `accounts` array of `{account_id,customer_id,balance}` and `rules`. Store opening whole-Taka balances. Do not infer session closure from night_end (N0 ends earlier). Rulesets contain version string, default decision/reason and rules with string id/text, integer priority and boolean enabled. The grader guarantees well-formed rulesets, valid metadata and nesting ≤5. Distinguish missing required event/config fields from provider failure on valid text.

**V3 — Error matrix.** Return only `{"error":"CODE"}`. Test status, exact code and subsequent corrected delivery.

| Status/code | Trigger and required state behavior |
|---|---|
| 400 MALFORMED_JSON | Broken/empty JSON, null top-level, scalar or array instead of an object. Test raw HTTP bodies. |
| 400 MISSING_FIELD | Absent or null required field, including nested fields, except nullable values explicitly allowed above. |
| 400 INVALID_FIELD | Wrong type or impossible value, including invalid enums other than unknown event type, malformed timestamp/date, invalid amount. |
| 400 UNKNOWN_TYPE | Present string type outside the event union. |
| 400 UNKNOWN_SESSION | No prior start for session_id and event is not its start. |
| 400 UNKNOWN_ACCOUNT | Unknown money account_id or unknown INTERNAL counterparty account. |
| 409 PAYLOAD_MISMATCH | Already held/recorded seq with different payload. Preserve first accepted identity and response. |
| 409 STALE_SEQ | Cursor passed this unprocessed/given-up seq. No historical insertion or retroactive computation. |
| 422 COMPILATION_FAILED | Only a valid start/update that cannot compile. Consumes seq, persist and replay the exact error. C3 specifies resulting policy. |

Every invalid test event has one problem. A 400 must not initialize a session, persist an event, consume a turn, start a gap from the invalid event alone, alter history or poison a valid retry. A 409 must not mutate the winning event or any money/history. Test submission of valid seq after a 400 and subsequent gap skip when a correction never arrives. Unexpected status or non-JSON fails all checks on an event.

## 4. Compile policy and run the deterministic evaluator (RL §§1.1–1.8, PS §§8–10)

**C1 — Compiler interface.** Accept the complete wire ruleset on start/update. Take id, priority, enabled, default and version directly from JSON. Version is for logs and cannot identify a policy across sessions. Send only rule texts, stable input positions, published vocabulary with definitions and the output schema/examples to Gemini Flash through the Vercel AI SDK. Require a structured response per requested position with `when`, `then.{decision,reason,freeze}`, `stop`. Use one bounded batch of uncached enabled texts where practical. Skip disabled entries entirely for evaluation and dependencies. Maintain one deterministic catalog shared by prompt construction, AST checking, the feature executor and tests. Text may be rephrased, including outcome first, outcome last, or two sentences. No per-transaction model calls, history disclosure to the model, generated executable code, hard-coded rule IDs or routing on apparent fraud family.

Use a JSON-compatible bounded schema (up to five nested levels), validated locally with recursive Zod discriminated shapes for exactly one of leaf, all, any, not. If the provider's schema subset cannot express recursion, use a bounded flat array of nodes with child indices as transport. Verify root, acyclicity, arity, depth and reachability, then construct the same internal tree. Require one result for every requested position. Preserve grouping and list values/order, literal types and thresholds, including deliberate type mismatches. Normalize omitted freeze to false, allow true only on DECLINE, and copy identity/metadata from the input. An unsupported concept or window compiles as an internal **missing** leaf, retaining operator/value and parent negation. It must neither invent a feature nor fail the entire set merely because the concept is undefined. Distinguish an explicitly unsupported input meaning from an unusable or truncated model response.

**C2 — Translation acceptance corpus.** Compare the canonicalized trees to RL §1.7 for both N0 versions. Add hand-labeled *unseen* rules and paraphrase pairs. Assert decisions and full fact projections as well as structure so an invented `event.type` guard is visible in a negated expression. Generate cases from the following wording contract.

| Desk convention | Mapping and independent test |
|---|---|
| Meaning identifies a keyword | Link the complete type set, grouping key, filter, operation, window, inclusion and empty value. “Outgoing” enumerates transfer, MFS cash-out, card payment and bill payment. Test close lookalikes, such as prior vs inclusive sender counts. |
| Exact literal | Signed digits as written (e.g. -5, 50000), optional Taka/minutes. Open text in double quotes preserves case, spaces, Bangla and empty string. Rails, segments, age bands, entry modes and verdicts can be spoken by meaning. Test elderly, “aged 60 or more”, RTGS, quoted mixed-script lists. |
| Strict type | Map spoken true/false/null or explicitly named types, e.g. the number 1 versus the string "7000". Preserve an intentionally unsatisfiable comparison. |
| Boundaries | “At least”/“or more” → gte, “no more than”/“or less” → lte, “more than” → gt, “less than” → lt. Exercise threshold ±1 and equality. The desk avoids vague bounds. |
| Equality, missing, lists | “Is not equal to”/“something other than” → neq. “Not the case that” → scoped not. “Missing or null” → is_missing. “One of”/“none of” → in/not_in even for a singleton. “Contains any … ignoring case” → contains_any. Preserve empty lists/groups and order. |
| Grouping | “Both”, “either”, “all of these”, “any one of these” and enumerated groups identify all/any. Test nesting to 5, negated groups and an empty all/any. Never infer an extra predicate from a title, example, payee name or memo. |
| Outcome | “Approve”, “hold (for the analysts)”, “decline” → APPROVE/HOLD/DECLINE even when equal to default. “Account takeover”, “mule activity”, “social engineering scam”, “card testing”, “dormant reactivation”, “no fraud reason” → ACCOUNT_TAKEOVER, MULE_ACTIVITY, SOCIAL_ENGINEERING_SCAM, CARD_TESTING, DORMANT_REACTIVATION, NONE. System reasons cannot come from AI. |
| Freeze and stop | “Freeze the account” sets freeze; absence means false. “Don't check any further rules” sets stop; “keep checking the rest” clears it. Test both flags independently, apostrophe variants, decision first, and rephrased rules with unchanged ID. Outcome synonyms like “block” are outside the published convention. |

**Published compiler goldens (RL p. 8).** Use these exact trees as independent test expectations. A single fixture decision cannot distinguish the correct tree from many incorrect translations.

| Text(s) | Expected condition tree | Outcome |
|---|---|---|
| R-1 and R-2 versions of R-ATO-02 | `all(lte(f.mins_since_sim_swap,60), eq(counterparty.is_new,true), any(gte(event.amount,50000), gte(f.out_count_10m,1)))` | DECLINE, ACCOUNT_TAKEOVER, freeze true, stop true |
| R-2 version of R-ATO-03 | `all(gte(f.failed_logins_45m,2), lte(f.mins_since_sim_swap,60))` | HOLD, ACCOUNT_TAKEOVER, freeze false, stop false |

Use the ordinary leaf shape `{"fact":"event.amount","op":"gte","value":50000}` in the actual JSON golden. The function notation above makes nesting visible. Test the two branches of the first rule separately at their boundaries, with swap absent, with an existing payee and with both rules otherwise eligible. The first rule's matched stop must suppress the second ID while its enabled fact dependencies still appear.

**C3 — Live reliability.** Cache successful translations by exact text + catalog/prompt/schema/model revision, then attach metadata afresh. Cache full active rules and their dependencies durably per session. Single-flight identical concurrent compilation with per-request deadline handling. A failed request is cached as an event answer, not as a permanent translation of its text. Low-variance settings, bounded output and a fixed tested model configuration. Budget from actual HTTP receipt including time queued. Set an abort deadline before 8 s with room for database commit and response. Use at most one repair for structurally invalid output if measured headroom permits. Test missing entries, bad JSON/schema, provider timeout/429, cold compiler, identical version with different texts and a late provider result after timeout. Never publish partial policy. Successful start/update gives the plain ACK. A failed start commits config/accounts and the supplied default with zero active rules. A failed update retains the entire previous policy and default. Both persist 422, advance and replay without a second model call. The expected answer is always ACK for valid rulesets, and later events are graded against the correct rules. 422 is a recovery path, not a successful parsing strategy.

**R1 — Leaves and groups.** Every node returns boolean. A missing sentinel represents absent paths, nulls, unknown phrases, non-applicable keys and undefined feature windows. All leaves except is_missing return false on missing, even neq/not_in. A surrounding not inverts the result. Arrays cannot be indexed through event paths. Type checks precede comparison. Never parse numeric strings, coerce booleans, trim strings or treat empty strings as missing.

| Operator/form | Acceptance truth table to parameterize in Vitest |
|---|---|
| eq, neq | Same JSON scalar type, exact equality/inequality; different types → both false. Exact case and whitespace. true compared with 1 → false even for neq. |
| gt, gte, lt, lte | Numeric fact and integer operand. Test negative, equal, large (>2³¹), and mismatched operand/fact types. |
| in, not_in | Array membership by exact type and value. Differently typed elements never match. Present fact with [] → false/true; missing fact → false/false. Test singleton, mixed list and wrong operand kind. |
| contains_any | String versus string array, normalize both sides to Unicode NFC and lowercase, then substring match. Test Bangla/case, composed/decomposed text, empty array false, [""] matches even a present empty string, non-string false. eq must remain exact. |
| is_missing | Ignore operand. Absent/null/undefined keyword true, false/0/"" present. |
| all, any, not | Empty all true, empty any false. Evaluate nested groups to 5 levels, pure booleans. Verify not(neq(missing,x)) is true. |

**R2 — Rule scan.** For the snapshot before this seq, sort enabled rules by increasing integer priority then id by ascending Unicode **code point** sequence. Avoid locale sorting and UTF-16 code-unit ordering for supplementary characters. Record matched IDs in order. Stop only after a matching stop rule, and include that rule. If none match, use the supplied default decision **and reason**, including a non-APPROVE default. Apply the isolated multi-match policy from §10 only where necessary. Test shuffled input, ties including non-BMP IDs, disabled matches, nonmatching stop, matching stop, multiple continues and rule removal/replacement. No rules ever run on money-in or non-money events.

**R3 — Response projection.** At compile time traverse every enabled AST and collect ordered unique published built-in and feature dependencies. At evaluation compute all of them once on the pre-event snapshot, regardless of short-circuit, stop, or whether any rule matches. Use the same values for evaluation, `facts` and explanation. Resolve `event.*` directly and never echo it. Missing known value → null, unknown name → omit (allowed), disabled-only and unused keys → omit. Include `facts:{}` if the engine ran with no dependencies. Test a first-rule stop with an unvisited later rule's fact, short-circuit in a leaf group, unknown under not, default, disabled-only dependencies, and bypassed events with no facts.

## 5. Keyword implementation and per-row test specification (F1–F3, RL §§1.5–1.6, §2)

**F1 — Event fields.** Bind the following table to a typed catalog. Each entry below expands to its full dotted name. For every path, test the exact value from a representative event, missing/null when unavailable, and exclusion from `facts`. For fields belonging only to events that cannot reach rules, exercise the resolver directly and test missing on a money-out event. Unknown fields in payloads and event keywords are discussed in §10.

| Prefix | Published suffixes |
|---|---|
| `event.` | `type`, `amount`, `account_id`, `geo`, `device_id`, `rail`, `memo`, `agent_id`, `card_id`, `entry_mode`, `biller_category`, `source`, `source_country`, `success`, `old_device_id`, `new_device_id`, `method`, `ref_seq`, `verdict` |
| `event.customer.` | `id`, `segment`, `age_band`, `account_age_days`, `last_active_days`, `avg_monthly_out`, `home_geo` |
| `event.counterparty.` | `account_id`, `bank`, `name`, `first_seen` |
| `event.beneficiary.` | `account_id`, `bank`, `name` |
| `event.merchant.` | `id`, `category`, `country` |

**F2 — Built-ins.** All values are as of this event before its effects. Evaluate only after the ledger gates.

| Keyword | Implementation and decisive test |
|---|---|
| `account.balance` | Source available balance immediately before this debit/reservation. Prior open hold reduces it. Compare to response balance_after. |
| `txn.hour` | Dhaka hour of `ts`, 0–23. Test 23:59:59 → 00:00:00 with receipt in a different hour. |
| `txn.geo_is_home` | Exact geo equality on outgoing events that carry geo, missing otherwise. Test case difference and a card event. |
| `txn.amount_pct_of_monthly_avg` | Integer floor(amount × 100 / max(1, customer.avg_monthly_out)). Test 0 denominator, truncation and large intermediate. |
| `counterparty.is_new` | TRANSFER only, exactly whether the supplied first_seen is null. Test repeat payee still carrying null. |
| `counterparty.first_seen_days` | TRANSFER with a date, difference between Dhaka calendar dates. Null date → missing. Test local midnight, same day and leap day. |
| `counterparty.confirmed_fraud` | TRANSFER only, session-wide set of payees confirmed by FRAUD on an earlier processed transfer. Test another sender paying that payee and a same-named payee in another session. |
| `counterparty.mins_since_beneficiary_add` | TRANSFER only, floor elapsed minutes since the latest add of this exact payee by this customer. Missing if never. Test competing payee/customer and second add. |

**F3 — Historical catalog and golden cases.** Build a declarative registry or equivalent explicit definitions. The table below is the test manifest. Each name in a grouped row is an independent test target. Only the windows listed are valid. Each window uses both ends of [ts − W minutes, ts]. Earlier means previously committed valid events of this night, in seq order, including declined, frozen, insufficient-funds and held attempts regardless of verdict. No duplicates, 400s, lost slots, conflicts or synthetic ledger legs. Count current only in rows marked **yes**, once, if its type, key and filters qualify. On each row test a qualifying prior, a nonqualifying prior (type, key or filter), the empty result shown, and current inclusion/exclusion. For each timed window also test exact lower boundary and one second outside.

Keys: **A** = account_id, **C** = customer.id, **K** = card_id, **D** = device_id, **P** = counterparty.account_id. **OUT** = TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY. A current event missing the grouping key yields missing even for counts/sums; past events missing the key do not count. A current event can query a feature of a different event type when it has the key. Distinct means typed distinct values. Sums skip absent amounts. Max on an empty set and latest/since without a qualifying prior are missing (echo null).

| Exact keyword(s) | Key | Eligible events and measure | Window (min) | Current | Empty |
|---|---|---|---|---|---|
| `f.agents_90m` | A | MFS_CASHOUT distinct agent_id | 90 | yes | 0 |
| `f.bills_20m` | A | BILL_PAY count | 20 | no | 0 |
| `f.card_30m`, `f.card_cnt_5m`, `f.card_count_10m`, `f.card_txn_15m` | K | CARD_TXN count | 30, 5, 10, 15 respectively | no | 0 |
| `f.card_max_120m` | K | CARD_TXN max amount | 120 | yes | null |
| `f.card_max_30m` | K | CARD_TXN max amount | 30 | no | null |
| `f.cash_count_60m` | C | MFS_CASHOUT count | 60 | no | 0 |
| `f.cash_max_45m` | A | MFS_CASHOUT max amount | 45 | no | null |
| `f.cashouts_10m` | A | MFS_CASHOUT count | 10 | no | 0 |
| `f.cp_senders_30m` | P | TRANSFER distinct sending account_id | 30 | yes | 0 |
| `f.cust_amt_60m` | C | TRANSFER or LOGIN sum amount, typically skip LOGIN without amount | 60 | no | 0 |
| `f.dev_big_60m` | D | TRANSFER or MFS_CASHOUT count with amount ≥10000 and device key present | 60 | no | 0 |
| `f.dev_fail_30m` | D | LOGIN count, success exactly false | 30 | no | 0 |
| `f.dev_people_60m` | D | LOGIN or TRANSFER distinct customer.id | 60 | no | 0 |
| `f.devices_60m` | C | LOGIN distinct device_id, successes and failures | 60 | no | 0 |
| `f.failed_25m`, `f.failed_logins_20m`, `f.failed_logins_30m`, `f.failed_logins_45m`, `f.failed_logins_60m` | C | LOGIN count, success exactly false | 25, 20, 30, 45, 60 | no | 0 |
| `f.last_memo` | A | Latest TRANSFER → memo | whole night | no | null |
| `f.last_out_memo` | A | Latest TRANSFER or MFS_CASHOUT → memo | whole night | no | null |
| `f.last_reset_method` | C | Latest PASSWORD_RESET → method | whole night | no | null |
| `f.mins_since_device_change` | C | Elapsed since latest DEVICE_CHANGE | whole night | no | null |
| `f.mins_since_fail` | C | Elapsed since latest LOGIN with success false | whole night | no | null |
| `f.mins_since_login` | C | Elapsed since latest LOGIN with success true | whole night | no | null |
| `f.mins_since_out` | A | Elapsed since latest OUT | whole night | no | null |
| `f.mins_since_reset` | C | Elapsed since latest PASSWORD_RESET | whole night | no | null |
| `f.mins_since_sim_swap` | C | Elapsed since latest SIM_SWAP | whole night | no | null |
| `f.new_device` | C | Latest DEVICE_CHANGE → new_device_id | whole night | no | null |
| `f.out_cnt_60m`, `f.out_count_10m`, `f.out_count_15m`, `f.out_count_20m`, `f.out_count_25m`, `f.out_count_30m` | A | OUT count | 60, 10, 15, 20, 25, 30 | no | 0 |
| `f.out_new_sum_90m` | A | TRANSFER sum amount when counterparty.first_seen missing/null | 90 | no | 0 |
| `f.out_sum_30m_inc` | A | OUT sum amount | 30 | yes | 0 |
| `f.out_sum_15m`, `f.out_sum_30m`, `f.out_sum_60m`, `f.out_sum_90m` | A | OUT sum amount | 15, 30, 60, 90 | no | 0 |
| `f.payers_60m` | P | TRANSFER distinct account_id | 60 | no | 0 |
| `f.senders_15m`, `f.senders_to_cp_60m` | P | TRANSFER distinct account_id | 15, 60 | yes | 0 |
| `f.small_card_10m` | K | CARD_TXN count with amount ≤100 | 10 | no | 0 |
| `f.tr_max_60m` | A | TRANSFER max amount | 60 | no | null |

Test all **49 expanded feature keys**. Include similar but unsupported spellings/windows such as `f.out_count_60m` and `f.failed_logins_25m`. The published `f.out_cnt_60m` and `f.failed_25m` are valid for those meanings. For a genuinely unsupported window, e.g. outgoing count over 17 minutes, compile a missing leaf. Minutes-since floors elapsed seconds/60 (59, 60, 119 seconds). For “latest” choose the event first, then read the value: latest null/absent memo hides an older present memo, and "" stays present. No retroactive recomputation of already-returned decisions after a rules update or verdict.

## 6. Bank transition and verdicts (B1–B4, PS §10)

Use a pure per-seq transition over committed state. Gross debits, reservations and credits must be explainable by the event journal. Maintain available balance directly, with separately identifiable open holds. Test every row at HTTP level with the *next* event observing the resulting balance, history, freeze or quota.

| Order | Task and transition | Acceptance example |
|---|---|---|
| 1 | B1. SALARY_CREDIT and REMITTANCE_IN always credit their account; APPROVE, ["NONE"], no matches/actions/rules. | Credit a frozen account, then read its increased available balance on a later frozen decline. |
| 2 | B1. Frozen outgoing source → DECLINE, ["ACCOUNT_FROZEN"], unchanged balance, empty matches/actions. | Source is both frozen and short of funds. Frozen wins. No second FREEZE action. |
| 3 | B1. Available < amount → DECLINE, ["INSUFFICIENT_FUNDS"], unchanged balance, empty matches/actions. | Equality passes to rules. An open hold can cause a later insufficient-funds decline. |
| 4 | B2. Otherwise evaluate active rules using pre-event balance/history. | A rule sees balance 100 before approving a 60 debit. Reply balance is 40. The same event only contributes to explicitly inclusive features. |
| 5 | B2. If outcome HOLD, check session-wide capacity bucket for the **Dhaka date and clock hour of ts**. If exhausted force APPROVE, replace reasons with ["HOLD_CAPACITY_EXCEEDED"], retain matches and facts. Increment usage only for final HOLDs. | Two senders contend for one slot. Only first by seq reserves. Test capacity zero, hour rollover, after-midnight hour and verdict before next request in the same hour. |
| 6 | B2. Only final DECLINE plus any matched DECLINE rule requesting freeze emits one `{"type":"FREEZE","account_id":<source>}` and freezes the source for the rest of the night. | Multiple freeze matches → one action. Matching HOLD, default decline with no freeze match and capacity overflow → no freeze. |
| 7 | B3. Apply effects once and persist reply. Outgoing APPROVE debits sender; INTERNAL also credits recipient atomically, even if recipient frozen. HOLD immediately reduces available and records reservation; no recipient credit yet. DECLINE has no money movement. | Compare both balances after approve/hold/decline via subsequent requests. A capacity-overridden INTERNAL hold credits recipient immediately like any approval. |
| Non-money | B4. Update applicable history, config/rules, end marker or verdict state and return ACK unless compile failed. | No money fields in ACK even for a verdict that releases funds. |

**Analyst transitions** (look up the actual stored answer at `ref_seq` in this session). Only an OPEN reservation changes balance on a verdict.

| Reference and verdict | Sender / receiver / payee outcome |
|---|---|
| Open HOLD, FRAUD | Release exact amount back to sender; close as released. No recipient credit. |
| Open HOLD, LEGIT | Close as captured. The sender already lost available balance on HOLD. On INTERNAL only, credit the receiving account once. |
| Already resolved, non-HOLD (including capacity override), non-money, skipped, absent or future ref | No money effect. Return ACK. Do not schedule a deferred settlement. |
| FRAUD on any processed TRANSFER | Independently mark its counterparty.account_id as confirmed for this session, regardless of the transfer's decision or hold status. Future transfers to that account by **any** customer see true. No reversal on a later LEGIT. |
| Duplicate event or later repeat verdict | Exact duplicate replays its response. A new verdict seq rechecks open status and idempotently marks a known fraudulent transfer payee. No second settlement or capacity refund. |

**Numeric ledger oracle.** Start A=100, B=20. Hold INTERNAL A→B 40 gives A=60, B=20. LEGIT gives A=60, B=60. Repeating LEGIT leaves both amounts unchanged. From the same held starting point FRAUD gives A=100, B=20 and records B as a confirmed payee. Compare external cases where only A exists. Additional cases: FRAUD on an approved or previously declined transfer, FRAUD on non-transfer hold, opposing verdicts after resolution, refund to frozen sender, attempted second spend of reserved funds, and two transfers sharing a recipient. Capacity never returns in that hour, even after release/capture. Record each actual input event exactly once in history; a credit to an INTERNAL recipient is a ledger effect and adds zero input events.

## 7. Ordering, isolation and idempotency (Q1–Q3, PS §§5–8, 10–12)

1. **Q1 — Admission and identity.** Key all mutable state by session_id, and event identity by (session_id, seq). Use a short admission critical section / single-owner mailbox to atomically get-or-create coordinator state and register a pending event before any asynchronous work that could admit a competitor. Coalesce identical pending requests onto one result. Compare committed payloads before checking cursor staleness: equal replays the original status, body, facts, balance and explanation; different → 409 PAYLOAD_MISMATCH. A seq below cursor with no committed record → 409 STALE_SEQ. Keep the executing seq visible as pending until commit/publish. Never hold the admission mutex while waiting for a missing predecessor, AI, a database connection or another HTTP handler. One night waiting must not stop other nights.
2. **Q2 — Reassemble by seq.** SESSION_START at 1 is delivered alone; a night ends at SESSION_END. When expected seq is pending, elect one drainer, process it, advance and drain the contiguous suffix. Future seqs wait with their HTTP requests open. Only an observed valid higher seq with a missing predecessor starts the configurable gap clock. Anchor it to local monotonic elapsed time, never event/receipt timestamps. Do not reset it for each duplicate or additional future arrival. On predecessor arrival, cancel/recheck timer; slow processing of an admitted predecessor is not a missing slot. On expiry recheck the cursor, timer generation and buffered minimum inside the coordinator, then persist the skip and resume (§10). A stale timer cannot skip an event admitted just before expiry. Idle sessions without a higher pending event have no gap to advance. Clear idle timers and release waiters after completion.
3. **Q3 — Exactly-once effects.** Commit one event and all its state changes before resolving its waiters. Cursor and result identity in PostgreSQL are the durable guard; enforce cursor precondition under a session-row lock or equivalent conditional update. Uniqueness of (session_id,seq) guards retries. Handle initial start insert races under a unique session key. If a commit acknowledgement is lost, read the journal and cursor before retrying. A transaction rollback leaves no partial debit, capacity use, history, rule installation, payee flag, or reply. On cache-publication failure drop/reload the session from committed storage. Replay old ACK, 200 or 422 exactly, even after a ruleset change, settlement, cache eviction or SESSION_END. A failed HTTP write after commit cannot safely be “compensated” by applying a second transition.

**Acceptance schedule.** Compare ordered and randomly shuffled HTTP submissions of a fixed valid night, retaining each response by seq. Test 4-before-3 with ≤100 ms stagger; drops with a higher waiting event; arrivals one tick before/after 1500 ms using fake timers; a late dropped copy ≥4 s after abandonment; duplicate while buffered, while compiling, while committing and after end; mismatching pending/committed copies; multiple holes; invalid/corrected seq; end behind a gap; and an unrelated night making progress during the wait. Keep the successor promise in flight while sending its predecessor. A serial client that awaits the successor first simulates loss, not reordering.

Run approximately 30-request bursts on one balance, including overspend, two-legged transfers, same-hour holds and duplicate verdicts. Compare every reply, final balances, open holds, capacity and history cardinality against the same events in seq order. Repeat with identical account/customer/device/card/payee/rule IDs in two simultaneous sessions. One night's freeze, fraud flag, capacity, history, default, cached answer and queue must never leak into the other.

## 8. Durable schema, transactions and caches

Proposed Drizzle migrations below. All joins on an event, account or payee include session_id. Use PostgreSQL exact whole-number amounts and integer-valued application arithmetic. Bind SQL values without lossy casts. Numeric range handling is in §10.

| Relation | Primary/unique key and principal fields | Purpose and write point |
|---|---|---|
| `sessions` | PK session_id; next_seq, started/ended state, night_start/end, capacity, gap_timeout_ms, active_ruleset JSONB (version, default, ordered compiled rules, dependencies and schema revision) | Session cursor, contract config and one atomically replaceable active policy. Start initializes with accounts. Failed start stores empty policy + supplied default. History of ruleset inputs is available from event journal. |
| `accounts` | PK (session_id,account_id); unique (session_id,customer_id); opening_balance, available_balance, frozen | Initialize from config. Update sender, receiver and freeze in event transaction. Preserve nonnegative available for valid inputs. |
| `events` | PK (session_id,seq); event_type, ts, original parsed payload/identity, HTTP status, serialized response body | Append one row per consumed event including ACK and 422. Primary key supports ref_seq, replay and ordered history load. Keep the exact response text for identical replay. No rows for invalid requests, 409s or skipped slots. |
| `holds` | PK/FK (session_id,ref_seq) → events; sender_id, internal_receiver_id nullable, amount, state OPEN/CAPTURED/RELEASED, resolved_by_seq nullable | Reserve only on final HOLD. Conditional resolution and same-transaction credit/refund ensure one settlement. |
| `hold_hours` | PK (session_id,Dhaka hour start instant); used_count | Increment with final HOLD, keep count for the full bucket even after verdict. |
| `fraud_payees` | PK (session_id,payee_account_id) | Insert on FRAUD for a known TRANSFER, including an external X- payee without a local accounts row. Insert on conflict does nothing. |

Use foreign keys to sessions and configured accounts where applicable. A remote payee is not a local account dependency. Write response/journal and dependent hold row in a compatible FK order within the transaction. A separate double-entry accounting service, durable work queue and synthetic recipient events are unnecessary. The immutable input and stored outcome, opening balances, open/resolved holds and materialized account balances suffice for audit and recovery.

**Atomic unit.** For a drained seq, derive the transition from the last committed snapshot, take the durable cursor guard, verify it still matches the snapshot, then apply all deltas and append the response/cursor in one short database transaction. Re-read and recompute if the guard changed. Never await Gemini inside it. A skip can advance the cursor transactionally with the first higher event or as a guarded skip transaction; distinguish skipped seqs by absence below cursor. After restart load current policy, balances, holds, quota and fraud set from durable rows, and rebuild history strictly by seq from accepted input events. Do not re-run the compiler, repeat money effects, or insert “lost” history. Recovery tests cover failure before commit, after commit but before reply, after skip, after a rule update and after a 422. Pending HTTP sockets and uncommitted buffered requests are process-local; correctness after their loss relies on grader/client redelivery. The documents promise no rerun.

**Performance design.** Keep immutable event references in ordered lists keyed by account, customer, card, device and payee. Index relevant events even if no current rule reads them. For the bounded windows, scan backward from the key's tail until before the lower bound, sharing results per fact for this evaluation. For latest/since, retain whole-night last values/timestamps or search indexed history. Do not expire a four-hour-old swap/reset just because the largest sliding window is 120 minutes. Use a slow full-history implementation or hand-computed goldens as an independent test oracle. Initialize cache per session on first use, avoid SQL per fact and per duplicate when hot, and issue compact writes per transaction. Reclaim ended/idle session caches only when they have no pending work; persisted replies and state remain accessible for the evaluation window. Bound the connection pool with headroom for concurrent nights. Measure cold reads and transaction round trips before introducing additional indexes or batching.

## 9. Verification, performance and submission

### Golden HTTP replay (PS §14, RL §1.7, N0)

Treat the fixture wrapper as harness data. Send only each delivery's `event` to `/decide`. Keep the expected status/body on the test side. Compare parsed JSON objects (property order immaterial), array order and exact values, including nulls and integer balances. The grader does not score explanation wording, but the practice regression can match the sample using a general deterministic formatter. The JSON physically lists seq 3 before 4; use `waves[0].order = [4,3]` for block 0, send concurrently in that arrival order and await both. The seq 3 received_at is later than seq 4's. Neither the array index nor receipt timestamp is the processing clock.

| Seq | Input and state checkpoint | Expected HTTP result |
|---:|---|---|
| 1 | S-014 start, A-113/C-113 opening 80000, capacity 5, gap 1500 ms, R-1 default APPROVE/NONE | 200 plain ACK |
| 2 | Failed LOGIN at 22:40 Dhaka | 200 plain ACK |
| 3 | Second failed LOGIN at 23:03, arrives after seq 4 | 200 plain ACK |
| 4 | SIM_SWAP at 23:05, held behind missing 3 until it arrives | 200 plain ACK |
| 5 | R-2 replaces R-1 at 23:10. Rephrased R-ATO-02 plus R-ATO-03 reading both earlier failed logins | 200 plain ACK |
| 6 | NPSB TRANSFER at 23:20 for 15000 to X-771, first_seen null. Latest swap 15 min ago. First rule fails both the ≥50000 and ≥1 prior outgoing branches. Second rule matches. | 200 HOLD; reasons ["ACCOUNT_TAKEOVER"], matches ["R-ATO-03"], actions [], balance_after 65000 |
| 7 | SESSION_END at 23:30 | 200 plain ACK |

Assert exactly four facts at seq 6: `f.mins_since_sim_swap=15`, `counterparty.is_new=true`, `f.out_count_10m=0`, `f.failed_logins_45m=2`. Expected explanation: `HOLD by R-ATO-03 (ACCOUNT_TAKEOVER); facts: f.mins_since_sim_swap=15, counterparty.is_new=true, f.out_count_10m=0, f.failed_logins_45m=2.` The fixture has `saved_reference=-22500.0`, `saved_if_answered=-22500.0`, `night_taka=null`. These are scoring metadata, not response fields or evidence of a general denominator rule. Run the replay with an injected golden compiler for deterministic CI, then with real Gemini on a clean session/store to exercise the deployed path. Copy N0 to fresh session IDs only for repeatable smoke runs or reset an isolated test database between exact replays. Never load expected bodies or fixture-specific rules in application code.

### Test gates and failure scenarios

| Gate | Test technique | Acceptance |
|---|---|---|
| Vocabulary and operators | Vitest table tests from §§4–5. Check runtime catalog keys against an independently transcribed manifest. Include threshold neighbors, escaped quotes, non-ASCII text, strict types, unsupported window under negation, multi-match policy and five levels. | Every published event path, built-in, historical keyword, allowed operator and reason has an assertion. Every derived fact has a value/missing test where applicable. |
| Stateful simulation | Pure deterministic transition tests plus Supertest sequences. Generate seeded nights spanning rules changes, competing holds, skipped refs, duplicate verdicts, credit into frozen accounts and shared payees. | Balances/holds agree with independent hand or serial oracle. Replies after an intentionally different prior decision use that actual history. No scoring labels enter production policy. |
| Contract/replay | Full N0 plus one-invalidity tests, every response shape, raw malformed bodies, 409s, 422s with forced provider failure and valid retry at a rejected 400 seq. | Exact status, code, arrays and fact values; exactly one response per request. Assert state and next seq after each error class. |
| Durable integration | Real disposable PostgreSQL schema with migrations, Drizzle transactions, forced rollback/disconnect and process restart. CI mock alone cannot prove transaction semantics. | No partial movements. Cold and warm replay match byte-for-byte body for duplicates. Rebuilt history includes pre-update and bypassed events. |
| Adversarial delivery | Fake timers for boundaries, real parallel HTTP for network behavior; shuffled 30-request bursts, concurrent nights, duplicate storms, conflicting payloads, corrected invalid slots, two gaps and slow compilation. | Same committed state and per-seq responses as the serial reference for valid equivalent deliveries. No deadlock, starvation of unrelated nights, or double advancement. |
| Live dependency and latency | Docker-local, then deployed public HTTPS. Measure cold start/readiness, warm/cold Neon, compiler cold/cache hit, provider throttling, max burst, late gap, mixed nights. Track per-request wall time from receipt, queue wait, compile time, transaction time, p50/p95/max and maximum pending depth. | **Every** tested `/decide` finishes below 8 s including held requests; `/health` returns 200 within 90 s. No uncaught errors or deadline-induced background double commits. |

A 30-event same-session burst leaves roughly 267 ms per sequential event within 8 s before overhead, or 217 ms after a full 1.5 s gap. These are planning budgets, not guaranteed quotas. Remote SQL round trips per event, waiting on the pool, repeated full-history scans, cold model calls and event-loop blocking are the major bottlenecks. Group transaction writes where sensible, keep app and Neon near each other, pre-load active policies and compute distinct facts once. Start with measured single-session serial throughput. If it misses the burst deadline, reduce SQL round trips first and repeat the correctness suite. If rule compilation threatens queued requests, consider speculative compilation of an already validated buffered update using its text only, with installation still strictly at its seq. Adopt that optimization only if timings require it.

### Deployment and contest handoff (PS §§4–6, 12–14)

- Build and pin the tested Node.js runtime, packages, lockfile and image. Type-check, run Vitest/Supertest, migrate a test database, smoke the production Docker entry point, then apply migrations once to the intended Neon database before accepting traffic.
- Configure Render as one web instance, single Node process, public HTTPS, bind `0.0.0.0:$PORT` and health path `/health`. Configure the Neon connection string and Gemini credentials/model via environment. Verify the actual service plan's sleep behavior, quota, database wake-up, model quota and TLS access using deployed timings. Keep initialization lazy where possible, but signal readiness only when the service can accept a night. Avoid a provider round trip per health request.
- Reserve time for a genuine public replay, cold wake-up, real concurrent wave and start/update compilation before the lock. Observe status/error rates, 422s, gap skips, pending depth, latency and DB connection failures using compact logs keyed by session/seq. Prevent accidental changes to the submitted revision. On shutdown, stop admission, drain in-flight commits within host grace time and release connections. In-memory queues require a single active owner. Avoid rolling redeploys during evaluation.
- Submit **HTTPS base URL, GitHub repository public or shared with organizer account, explanation video** via the form before **10 December 2026 at 22:00 Bangladesh time (UTC+06:00)**. No commits or redeploys after lock. Keep service available for the entire 48 hours through **12 December 2026 at 22:00**. The cover summary lists URL/repo, but §§4 and 13 explicitly also require the video. No frontend is judged. Top 40 announcement is scheduled for 14 December at 22:00, onsite final 1–2 January 2027.
- Release evidence: recorded commit/image, migration revision, public health result, seven N0 replies, live compilation timings and max burst/gap latency. Confirm the submission form's actual access requirements from Participant Guidelines if available to the team. Those guidelines were not among the three official files supplied here.

## 10. Specification gaps and review decisions

Use the following as named policy choices with targeted tests. A test for an assumption records our implementation choice; it does not establish hidden reference behavior. Highest-impact items are first.

| Issue / evidence | Provisional behavior and verification |
|---|---|
| **Combining matching decisions and reasons.** RL §§1.2–1.3 specify scan order/stop. PS §§8.2, 10.2 specify ordered reasons and reference “any matched DECLINE rule.” Neither defines a winner for conflicting decisions, whether reasons come only from the winner(s), how to deduplicate, or how NONE mixes with a fraud family. N0 has one match. | Isolate a single aggregation function. Pending clarification, choose strongest matched decision DECLINE > HOLD > APPROVE, retain all matched IDs in evaluation order, collect distinct non-NONE reasons from all matches in first-seen order, emit ["NONE"] if none remain. Default applies only when no match. Pin explicit tests for permutations, same-reason duplicates, mixed NONE, matching stop and freeze from a different matched decline. Highest-priority organizer question. |
| **Precise gap algorithm.** PS §§6.2, 7.7, 8.4 define timeout, late behavior and errors but omit consecutive-gap advancement and timer restart policy. | On first evidence of a hole start a 1500 ms clock for the current expected seq. At expiry skip the missing range up to the lowest currently buffered seq. When progress reveals a separate hole, begin a fresh wait. Test adjacent and separated holes, predecessor arriving just before expiry, no buffer and slow in-order work. Prioritize a clarification if available. |
| **Duplicate identity.** “Same payload” and “ignore” extra fields do not say whether raw bytes, object member order, extra fields or optional null vs absence participate. 409 vs 400 priority for a structurally invalid conflicting copy is unspecified. | Compare canonical full parsed JSON structurally, ignoring object-key order/whitespace and preserving array order, values, extra keys and null vs absence. Preserve original body for replay. Validate structure/account first for malformed variants. Test key reordering, changed amount/metadata/extra, omitted vs null memo and pending conflicts. Single-problem invalid inputs limit precedence exposure. |
| **Rule field scope.** RL §1.5 says any event dotted path, RL §2 limits the vocabulary to its table, and PS §7.2 says ignore unlisted fields. `f.dev_big_60m` names MFS_CASHOUT but its schema has no device_id. `f.cust_amt_60m` names LOGIN without required amount. | Start from the published event path catalog and fields applicable to the current event type. Treat arbitrary extra/unpublished paths as missing; array indexes unsupported. For ordinary cash-outs without device skip device-keyed history; for ordinary logins skip absent amount in sums. Preserve raw payload for identity. Isolate policy for extra fields that resemble another type's fields; test it separately from official-schema inputs. |
| **Validation bounds.** PS describes valid time ordering, account ownership, ID examples and a fixed customer profile, without exhaustive error rules for violated cross-event guarantees, a second start, a fresh seq after end, unusual config bounds or multiple simultaneous errors. §7.4 describes earlier verdict refs but §10.4 explicitly defines future refs as no money effect. | Enforce stated field/domain and known-account checks; treat guaranteed stream structure as a grader precondition, with explicit replay/stale behavior even after end. Accept a well-typed future verdict ref as a no-op. Never invent an error code. Keep adversarial out-of-contract characterization tests distinct from graded expectations. |
| **Whole-number limits.** RL §1.4 says values can exceed 32 bits and gives no ceiling. Native JavaScript JSON parsing loses precision beyond 2⁵³−1, including amount × 100 even for smaller inputs. PostgreSQL int4 is too narrow. | Plan exact integer parsing/serialization at the HTTP boundary (lossless parser, typed integer normalization or lexeme preservation), BigInt for money/sums/ratios, and NUMERIC integer-valued columns. Emit JSON numeric tokens, not quoted strings or native BigInt passed to JSON.stringify. Preserve numeric types on persisted payloads, provider literals, ASTs and recovery. If provider numeric transport is unsafe, carry digit strings with explicit number type internally, validate against input digits, then decode exactly. Test >2³¹, intermediate >2⁵³, adjacent integers around 2⁵³ and replay precision. Any reduced supported range needs explicit team review. |
| **Fixture order and expected text.** PS §14 describes deliveries in send order; JSON lists 3,4 while wave metadata explicitly says [4,3]. PS §8.2 requires a faithful unscored explanation; fixture provides exact wording. | Follow the wave metadata for HTTP arrival and seq for processing. Match N0 explanation for regression, retain faithful general explanations (including capacity override and ledger gates) elsewhere. |
| **Compilation downgrade and 8 s.** PS §6 describes waiting for a start ACK; RL §1.8 specifically says a 422 still creates a session and later events proceed. Provider quotas, DB latency and retries are external; the grader gives no rollback/reconciliation protocol for a lost HTTP response. | Follow the explicit RL fallback. Persist the result before reply, abort or time-box unstarted/slow work early enough to commit and respond. If the network loses a committed reply, recover by journal lookup on retry. Test faults without claiming delivery guarantees across network failure. |
| **Consequences and external materials.** PS §11.1 gives a clamped ratio but does not define division by zero for synthetic scoring inputs. N0 has null night_taka; no private labels or branch generator are provided. PS §4 references separate guidelines/form. | Compute no live risk score or Taka-based override. In offline tests use known synthetic labels/positive reference, mark undefined ratios unscored, and do not claim a predicted hidden mark. Use the explicit submission items in PS §13; additional conduct/form conditions require the missing guidelines. |

### Source cross-check

The two user-provided PDF-to-Markdown conversions cover the same documents and were checked alongside the official pages. The rule-language conversion fragments identifiers in its examples and the last feature row; the PDF explicitly identifies `f.tr_max_60m` on p. 15. The implementation manifest above preserves the PDF spellings. The scoring table and the worked R-2 compilation were also checked against rendered pages. No additional multi-match precedence or consecutive-gap rule appeared in the conversions.

**Review gate.** Approve the policy choices in §10 or replace them with organizer clarification. Implementation can then begin with the phase 0 and 1 acceptance tests. This plan does not deploy or submit anything.
