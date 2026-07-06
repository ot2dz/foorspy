PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  hostname TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_scan_at TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sku TEXT,
  url TEXT,
  image TEXT,
  is_winner INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  UNIQUE (store_id, external_id)
);

CREATE TABLE IF NOT EXISTS product_snapshots (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL,
  scanned_at TEXT NOT NULL,
  price REAL,
  old_price REAL,
  qty REAL,
  sold REAL,
  visits REAL,
  direct_views REAL,
  facebook_views REAL,
  instagram_views REAL,
  conversion_rate REAL,
  estimated_ad_cost_euro REAL,
  estimated_cpa_euro REAL,
  estimated_revenue_dzd REAL,
  hot_score REAL,
  raw_json TEXT NOT NULL,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
CREATE INDEX IF NOT EXISTS idx_products_is_winner ON products(is_winner);
CREATE INDEX IF NOT EXISTS idx_snapshots_product_scanned ON product_snapshots(product_id, scanned_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_scanned ON product_snapshots(scanned_at DESC);
