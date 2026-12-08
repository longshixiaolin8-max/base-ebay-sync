-- Measures real on-disk bytes per product / order / audit entry (heap + TOAST + indexes)
-- with synthetic but realistically sized rows: Japanese title ~60 chars, description
-- ~800 chars, 5 image URLs, an English AI draft ~2.4KB of HTML, two channel listings.
-- Run against a THROWAWAY database with migrations applied (never production):
--   psql "$DATABASE_URL" -v n=10000 -v random=0 -f scripts/measure/row-bytes.sql   (compressible text: lower bound)
--   psql "$DATABASE_URL" -v n=10000 -v random=1 -f scripts/measure/row-bytes.sql   (random text, defeats TOAST compression: upper bound)
-- Real listings sit between the two.
\set ON_ERROR_STOP on
BEGIN;
CREATE FUNCTION pg_temp.txt(seed text, len int, rnd int, kana bool) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN rnd = 1 THEN
    (SELECT string_agg(CASE WHEN kana THEN chr(12354 + floor(random() * 80)::int)
                            ELSE substr('abcdefghijklmnopqrstuvwxyz     ', 1 + floor(random() * 31)::int, 1) END, '')
     FROM generate_series(1, len))
  ELSE left(repeat(seed, len / greatest(length(seed), 1) + 1), len) END
$$;
INSERT INTO tenants (id, name) VALUES ('00000000-0000-4000-8000-00000000beef', 'row-bytes-measure');
CREATE TEMP TABLE before_sizes AS
  SELECT relname, pg_total_relation_size(relid) AS b FROM pg_stat_user_tables
  WHERE relname IN ('product_master','inventory_master','channel_listings','ai_listing_draft','orders','audit_log');

INSERT INTO product_master (tenant_id, sku, source_channel, title, description_ja, brand, material, size_label, price_jpy, images, status, content_hash)
SELECT '00000000-0000-4000-8000-00000000beef', 'SKU-' || g, 'base',
  pg_temp.txt('ヴィンテージ着物 正絹 小紋 花柄 ', 60, :random, true),
  pg_temp.txt('昭和期の正絹小紋です。目立つ汚れやほつれはありませんが、経年による小さなシミがあります。身丈158cm、裄丈64cm。', 800, :random, true),
  NULL, '正絹', 'M', 3000 + g % 20000,
  jsonb_build_array('https://baseec-img-mng.akamaized.net/images/item/origin/' || md5(g::text) || '_1.jpg',
                    'https://baseec-img-mng.akamaized.net/images/item/origin/' || md5(g::text) || '_2.jpg',
                    'https://baseec-img-mng.akamaized.net/images/item/origin/' || md5(g::text) || '_3.jpg',
                    'https://baseec-img-mng.akamaized.net/images/item/origin/' || md5(g::text) || '_4.jpg',
                    'https://baseec-img-mng.akamaized.net/images/item/origin/' || md5(g::text) || '_5.jpg'),
  'listed', md5('h' || g)
FROM generate_series(1, :n) g;

INSERT INTO inventory_master (tenant_id, product_id, quantity)
SELECT tenant_id, id, 1 FROM product_master WHERE tenant_id = '00000000-0000-4000-8000-00000000beef';

INSERT INTO channel_listings (tenant_id, product_id, channel, external_id, status, last_synced_at, last_synced_price_jpy)
SELECT tenant_id, id, c, c || '-' || md5(id::text), 'listed', now(), price_jpy
FROM product_master, (VALUES ('base'), ('ebay')) v(c) WHERE tenant_id = '00000000-0000-4000-8000-00000000beef';

INSERT INTO ai_listing_draft (tenant_id, product_id, title_en, description_html_en, category_candidates, item_specifics, seo_keywords,
  suggested_price_usd_cents, confidence_flags, needs_human_review, review_notes, condition, source_content_hash, prompt_version)
SELECT tenant_id, id,
  'Vintage Japanese Kimono Pure Silk Komon Floral Pattern Showa Era Women M Size',
  '<h2>Vintage Japanese Kimono</h2><p>' || pg_temp.txt('A pure silk komon kimono from the Showa era with a delicate floral pattern. ', 2200, :random, false) || '</p><ul><li>Length: 158cm</li><li>Sleeve: 64cm</li></ul>',
  '[{"id":"155247","name":"Kimonos","confidence":0.82},{"id":"11524","name":"Asian Antiques","confidence":0.41}]',
  '{"Material":"Silk","Size":"M","Style":"Kimono","Country of Origin":"Japan","Pattern":"Floral","Era":"Showa"}',
  '["vintage kimono","silk kimono","japanese kimono","komon","showa"]',
  4500, '{"brand":"unknown","material":"source","size":"source"}', false, '[]', 'USED_GOOD', content_hash, 'listing-v3'
FROM product_master WHERE tenant_id = '00000000-0000-4000-8000-00000000beef';

INSERT INTO orders (tenant_id, product_id, channel, external_order_id, quantity, status, sale_price_jpy, sale_price_usd_cents,
  ebay_fee_usd_cents, payment_fee_usd_cents, placed_at, paid_at, ebay_line_item_id, tracking_number, shipping_carrier_code, buyer_name, ship_to_country_code)
SELECT tenant_id, id, 'ebay', '12-' || lpad((row_number() over ())::text, 5, '0') || '-' || substr(md5(id::text), 1, 5), 1, 'SHIPPED',
  price_jpy, 4500, 600, 130, now(), now(), substr(md5(id::text), 1, 12), 'EJ' || substr(md5(id::text), 1, 9) || 'JP', 'JapanPost', 'John Smith', 'US'
FROM product_master WHERE tenant_id = '00000000-0000-4000-8000-00000000beef';

INSERT INTO audit_log (tenant_id, actor, action, entity_type, entity_id, after)
SELECT tenant_id, 'system:ebay-sync-worker', 'listing_published', 'product', id::text,
  jsonb_build_object('externalId', 'ebay-' || md5(id::text), 'priceJpy', price_jpy)
FROM product_master WHERE tenant_id = '00000000-0000-4000-8000-00000000beef';

ANALYZE product_master, inventory_master, channel_listings, ai_listing_draft, orders, audit_log;

SELECT s.relname,
       (pg_total_relation_size(s.relname::regclass) - b.b) / :n AS bytes_per_product
FROM before_sizes b JOIN pg_stat_user_tables s USING (relname)
ORDER BY 1;
ROLLBACK;
