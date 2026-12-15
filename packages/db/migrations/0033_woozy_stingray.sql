CREATE TABLE IF NOT EXISTS "ebay_taxonomy_cache" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "listing_holds" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"content_hash" text NOT NULL,
	"gaps" jsonb NOT NULL,
	"missing_aspects" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_listing_draft" ADD COLUMN IF NOT EXISTS "generation_source" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "listing_holds" ADD CONSTRAINT "listing_holds_product_id_product_master_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product_master"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "listing_holds" ADD CONSTRAINT "listing_holds_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "listing_holds_tenant_idx" ON "listing_holds" USING btree ("tenant_id");--> statement-breakpoint
-- Internal tables: never readable through Supabase's public API. The app connects as the
-- table owner, which RLS does not restrict.
ALTER TABLE "listing_holds" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ebay_taxonomy_cache" ENABLE ROW LEVEL SECURITY;
