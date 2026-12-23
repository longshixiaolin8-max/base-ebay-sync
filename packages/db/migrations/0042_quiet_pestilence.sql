CREATE TABLE IF NOT EXISTS "base_photo_reorders" (
	"change_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"base_item_id" text NOT NULL,
	"before_images" jsonb NOT NULL,
	"photo_order" jsonb NOT NULL,
	"keep" integer NOT NULL,
	"copies" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"phase" text DEFAULT 'copy' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "base_photo_reorders" ADD CONSTRAINT "base_photo_reorders_change_id_product_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."product_changes"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "base_photo_reorders" ADD CONSTRAINT "base_photo_reorders_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "base_photo_reorders" ADD CONSTRAINT "base_photo_reorders_product_id_product_master_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product_master"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "base_photo_reorders_product_idx" ON "base_photo_reorders" USING btree ("tenant_id","product_id");--> statement-breakpoint
ALTER TABLE "base_photo_reorders" ENABLE ROW LEVEL SECURITY;
