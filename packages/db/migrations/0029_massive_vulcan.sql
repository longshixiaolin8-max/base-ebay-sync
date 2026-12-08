CREATE TABLE IF NOT EXISTS "platform_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "scaling_snapshots" (
	"taken_on" text PRIMARY KEY NOT NULL,
	"readings" jsonb NOT NULL,
	"decision" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Operator-only data (bank balance, budget): never readable through Supabase's public API.
-- The app connects as the table owner, which RLS does not restrict.
ALTER TABLE "platform_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "scaling_snapshots" ENABLE ROW LEVEL SECURITY;
