CREATE TABLE IF NOT EXISTS "fx_rate_cache" (
	"pair" text PRIMARY KEY NOT NULL,
	"usd_per_jpy" double precision NOT NULL,
	"rate_date" text NOT NULL,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "product_candidates" (
	"tenant_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"price_jpy" integer NOT NULL,
	"image_url" text,
	"quantity" integer NOT NULL,
	"pinned_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_candidates_tenant_id_sku_pk" PRIMARY KEY("tenant_id","sku")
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
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "product_selection_mode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "product_candidates" ADD CONSTRAINT "product_candidates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
UPDATE "channel_listings" SET "published_at" = coalesce("last_synced_at", "created_at") WHERE "published_at" IS NULL AND "external_id" IS NOT NULL AND "status" = 'published';--> statement-breakpoint
ALTER TABLE "fx_rate_cache" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_candidates" ENABLE ROW LEVEL SECURITY;
