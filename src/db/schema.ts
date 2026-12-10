import { sql } from "drizzle-orm";
import {
  boolean, check, foreignKey, integer, jsonb, numeric, pgSchema, primaryKey,
  text, timestamp, unique,
} from "drizzle-orm/pg-core";

export const nightWatch = pgSchema("night_watch");
const instant = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const sessions = nightWatch.table("sessions", {
  sessionId: text("session_id").primaryKey(),
  nextSeq: integer("next_seq").notNull(),
  ended: boolean("ended").notNull().default(false),
  nightStart: instant("night_start").notNull(),
  nightEnd: instant("night_end").notNull(),
  holdCapacityPerHour: integer("hold_capacity_per_hour").notNull(),
  gapTimeoutMs: integer("gap_timeout_ms").notNull(),
  activeRuleset: jsonb("active_ruleset").notNull(),
});

const sessionKey = () => text("session_id").notNull().references(() => sessions.sessionId);

export const accounts = nightWatch.table("accounts", {
  sessionId: sessionKey(),
  accountId: text("account_id").notNull(),
  customerId: text("customer_id").notNull(),
  openingBalance: numeric("opening_balance").notNull(),
  availableBalance: numeric("available_balance").notNull(),
  frozen: boolean("frozen").default(false).notNull(),
}, (t) => [
  primaryKey({ columns: [t.sessionId, t.accountId] }),
  unique().on(t.sessionId, t.customerId),
  check("opening_balance_valid", sql`${t.openingBalance} >= 0 AND ${t.openingBalance} = trunc(${t.openingBalance})`),
  check("available_balance_valid", sql`${t.availableBalance} >= 0 AND ${t.availableBalance} = trunc(${t.availableBalance})`),
]);

export const events = nightWatch.table("events", {
  sessionId: sessionKey(),
  seq: integer("seq").notNull(),
  eventType: text("event_type").notNull(),
  ts: instant("ts").notNull(),
  // Retain the JSON numeric literals and the exact reply emitted for this sequence.
  payloadJson: text("payload_json").notNull(),
  httpStatus: integer("http_status").notNull(),
  responseBody: text("response_body").notNull(),
  // Active ruleset produced by a successful SESSION_START / RULES_UPDATE (null otherwise).
  compiledRules: jsonb("compiled_rules"),
}, (t) => [primaryKey({ columns: [t.sessionId, t.seq] })]);

export const holds = nightWatch.table("holds", {
  sessionId: sessionKey(),
  refSeq: integer("ref_seq").notNull(),
  senderId: text("sender_id").notNull(),
  internalReceiverId: text("internal_receiver_id"),
  amount: numeric("amount").notNull(),
  state: text("state", { enum: ["OPEN", "CAPTURED", "RELEASED"] }).notNull(),
  resolvedBySeq: integer("resolved_by_seq"),
}, (t) => [
  primaryKey({ columns: [t.sessionId, t.refSeq] }),
  foreignKey({ columns: [t.sessionId, t.refSeq], foreignColumns: [events.sessionId, events.seq] }),
  foreignKey({ columns: [t.sessionId, t.resolvedBySeq], foreignColumns: [events.sessionId, events.seq] }),
  foreignKey({ columns: [t.sessionId, t.senderId], foreignColumns: [accounts.sessionId, accounts.accountId] }),
  foreignKey({ columns: [t.sessionId, t.internalReceiverId], foreignColumns: [accounts.sessionId, accounts.accountId] }),
  check("hold_amount_valid", sql`${t.amount} > 0 AND ${t.amount} = trunc(${t.amount})`),
  check("hold_resolution_valid", sql`(${t.state} = 'OPEN' AND ${t.resolvedBySeq} IS NULL)
    OR (${t.state} IN ('CAPTURED', 'RELEASED') AND ${t.resolvedBySeq} IS NOT NULL)`),
]);

export const holdHours = nightWatch.table("hold_hours", {
  sessionId: sessionKey(),
  hourStart: instant("hour_start").notNull(),
  usedCount: integer("used_count").notNull(),
}, (t) => [
  primaryKey({ columns: [t.sessionId, t.hourStart] }),
  check("quota_nonnegative", sql`${t.usedCount} >= 0`),
]);

export const fraudPayees = nightWatch.table("fraud_payees", {
  sessionId: sessionKey(),
  payeeAccountId: text("payee_account_id").notNull(),
}, (t) => [primaryKey({ columns: [t.sessionId, t.payeeAccountId] })]);
