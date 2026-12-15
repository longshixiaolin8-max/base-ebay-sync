CREATE TABLE IF NOT EXISTS "fx_rate_cache" (
	"pair" text PRIMARY KEY NOT NULL,
	"usd_per_jpy" double precision NOT NULL,
	"rate_date" text NOT NULL,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_listing_draft" ADD COLUMN IF NOT EXISTS "price_set_by" text;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "last_synced_price_usd_cents" integer;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "published_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "repriced_usd_cents" integer;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "repriced_for_price_jpy" integer;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "repriced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "reprice_reason" text;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "paused_reason" text;--> statement-breakpoint
ALTER TABLE "channel_listings" ADD COLUMN IF NOT EXISTS "price_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "profit_policy" jsonb;--> statement-breakpoint
-- Listings already live before V15: their go-live time is the last successful sync (best record kept).
UPDATE "channel_listings" SET "published_at" = coalesce("last_synced_at", "created_at") WHERE "published_at" IS NULL AND "external_id" IS NOT NULL AND "status" = 'published';--> statement-breakpoint
-- Internal table: never readable through Supabase's public API (the app connects as the owner).
ALTER TABLE "fx_rate_cache" ENABLE ROW LEVEL SECURITY;
