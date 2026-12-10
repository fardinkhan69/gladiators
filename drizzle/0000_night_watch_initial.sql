CREATE SCHEMA IF NOT EXISTS "night_watch";
--> statement-breakpoint
CREATE TABLE "night_watch"."accounts" (
	"session_id" text NOT NULL,
	"account_id" text NOT NULL,
	"customer_id" text NOT NULL,
	"opening_balance" numeric NOT NULL,
	"available_balance" numeric NOT NULL,
	"frozen" boolean DEFAULT false NOT NULL,
	CONSTRAINT "accounts_session_id_account_id_pk" PRIMARY KEY("session_id","account_id"),
	CONSTRAINT "accounts_session_id_customer_id_unique" UNIQUE("session_id","customer_id"),
	CONSTRAINT "opening_balance_valid" CHECK ("night_watch"."accounts"."opening_balance" >= 0 AND "night_watch"."accounts"."opening_balance" = trunc("night_watch"."accounts"."opening_balance")),
	CONSTRAINT "available_balance_valid" CHECK ("night_watch"."accounts"."available_balance" >= 0 AND "night_watch"."accounts"."available_balance" = trunc("night_watch"."accounts"."available_balance"))
);
--> statement-breakpoint
CREATE TABLE "night_watch"."events" (
	"session_id" text NOT NULL,
	"seq" integer NOT NULL,
	"event_type" text NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"payload_json" text NOT NULL,
	"http_status" integer NOT NULL,
	"response_body" text NOT NULL,
	CONSTRAINT "events_session_id_seq_pk" PRIMARY KEY("session_id","seq")
);
--> statement-breakpoint
CREATE TABLE "night_watch"."fraud_payees" (
	"session_id" text NOT NULL,
	"payee_account_id" text NOT NULL,
	CONSTRAINT "fraud_payees_session_id_payee_account_id_pk" PRIMARY KEY("session_id","payee_account_id")
);
--> statement-breakpoint
CREATE TABLE "night_watch"."hold_hours" (
	"session_id" text NOT NULL,
	"hour_start" timestamp with time zone NOT NULL,
	"used_count" integer NOT NULL,
	CONSTRAINT "hold_hours_session_id_hour_start_pk" PRIMARY KEY("session_id","hour_start"),
	CONSTRAINT "quota_nonnegative" CHECK ("night_watch"."hold_hours"."used_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "night_watch"."holds" (
	"session_id" text NOT NULL,
	"ref_seq" integer NOT NULL,
	"sender_id" text NOT NULL,
	"internal_receiver_id" text,
	"amount" numeric NOT NULL,
	"state" text NOT NULL,
	"resolved_by_seq" integer,
	CONSTRAINT "holds_session_id_ref_seq_pk" PRIMARY KEY("session_id","ref_seq"),
	CONSTRAINT "hold_amount_valid" CHECK ("night_watch"."holds"."amount" > 0 AND "night_watch"."holds"."amount" = trunc("night_watch"."holds"."amount")),
	CONSTRAINT "hold_resolution_valid" CHECK (("night_watch"."holds"."state" = 'OPEN' AND "night_watch"."holds"."resolved_by_seq" IS NULL)
    OR ("night_watch"."holds"."state" IN ('CAPTURED', 'RELEASED') AND "night_watch"."holds"."resolved_by_seq" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "night_watch"."sessions" (
	"session_id" text PRIMARY KEY NOT NULL,
	"next_seq" integer NOT NULL,
	"ended" boolean DEFAULT false NOT NULL,
	"night_start" timestamp with time zone NOT NULL,
	"night_end" timestamp with time zone NOT NULL,
	"hold_capacity_per_hour" integer NOT NULL,
	"gap_timeout_ms" integer NOT NULL,
	"active_ruleset" jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "night_watch"."accounts" ADD CONSTRAINT "accounts_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "night_watch"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."events" ADD CONSTRAINT "events_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "night_watch"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."fraud_payees" ADD CONSTRAINT "fraud_payees_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "night_watch"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."hold_hours" ADD CONSTRAINT "hold_hours_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "night_watch"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."holds" ADD CONSTRAINT "holds_session_id_sessions_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "night_watch"."sessions"("session_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."holds" ADD CONSTRAINT "holds_session_id_ref_seq_events_session_id_seq_fk" FOREIGN KEY ("session_id","ref_seq") REFERENCES "night_watch"."events"("session_id","seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."holds" ADD CONSTRAINT "holds_session_id_resolved_by_seq_events_session_id_seq_fk" FOREIGN KEY ("session_id","resolved_by_seq") REFERENCES "night_watch"."events"("session_id","seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."holds" ADD CONSTRAINT "holds_session_id_sender_id_accounts_session_id_account_id_fk" FOREIGN KEY ("session_id","sender_id") REFERENCES "night_watch"."accounts"("session_id","account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "night_watch"."holds" ADD CONSTRAINT "holds_session_id_internal_receiver_id_accounts_session_id_account_id_fk" FOREIGN KEY ("session_id","internal_receiver_id") REFERENCES "night_watch"."accounts"("session_id","account_id") ON DELETE no action ON UPDATE no action;
