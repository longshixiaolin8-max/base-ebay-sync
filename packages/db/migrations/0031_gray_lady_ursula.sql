CREATE TABLE IF NOT EXISTS "job_scheduler_state" (
	"job_type" text NOT NULL,
	"tenant_key" text NOT NULL,
	"pass" double precision NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_scheduler_state_job_type_tenant_key_pk" PRIMARY KEY("job_type","tenant_key")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "jobs_type_status_tenant_available_at_idx" ON "jobs" USING btree ("type","status",coalesce("payload" ->> 'tenantId', ''),"available_at");--> statement-breakpoint
-- Internal scheduler bookkeeping: never readable through Supabase's public API.
-- The app connects as the table owner, which RLS does not restrict.
ALTER TABLE "job_scheduler_state" ENABLE ROW LEVEL SECURITY;
