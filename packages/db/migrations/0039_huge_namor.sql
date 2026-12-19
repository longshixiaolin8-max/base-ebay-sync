CREATE TABLE IF NOT EXISTS "new_listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"target" text DEFAULT 'both' NOT NULL,
	"title_ja" text DEFAULT '' NOT NULL,
	"description_ja" text DEFAULT '' NOT NULL,
	"condition_key" text,
	"price_jpy" integer,
	"stock" integer DEFAULT 1 NOT NULL,
	"cost_jpy" integer,
	"photos" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"base_item_id" text,
	"images_added" integer DEFAULT 0 NOT NULL,
	"product_id" uuid,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "new_listings" ADD CONSTRAINT "new_listings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "new_listings" ADD CONSTRAINT "new_listings_product_id_product_master_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product_master"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "new_listings_tenant_idx" ON "new_listings" USING btree ("tenant_id","updated_at");--> statement-breakpoint
ALTER TABLE "new_listings" ENABLE ROW LEVEL SECURITY;
