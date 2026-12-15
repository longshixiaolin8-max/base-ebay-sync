CREATE TABLE IF NOT EXISTS "api_rate_counters" (
	"scope" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "api_rate_counters_scope_window_start_pk" PRIMARY KEY("scope","window_start")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "job_cursors" (
	"job" text PRIMARY KEY NOT NULL,
	"cursor" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Internal bookkeeping: never readable through Supabase's public API.
-- The app connects as the table owner, which RLS does not restrict.
ALTER TABLE "api_rate_counters" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "job_cursors" ENABLE ROW LEVEL SECURITY;
