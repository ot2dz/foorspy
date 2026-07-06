import { extractProductsFromHtml, inferProductCreatedAt, type NormalizedProduct } from "./parser";
import { calculateMetrics } from "./scoring";

type Env = {
  DB: D1Database;
};

type StoreRow = {
  id: string;
  url: string;
  hostname: string;
  created_at: string;
  last_scan_at: string | null;
};

type StoreListRow = StoreRow & {
  saved_products: number;
  tracked_products: number;
};

type ProductListRow = {
  product_id: string;
  store_id: string;
  store_url: string;
  external_id: string;
  name: string;
  sku: string | null;
  url: string | null;
  image: string | null;
  product_created_at: string | null;
  last_seen_at: string;
  scanned_at: string | null;
  price: number | null;
  old_price: number | null;
  qty: number | null;
  sold: number | null;
  visits: number | null;
  direct_views: number | null;
  facebook_views: number | null;
  instagram_views: number | null;
  conversion_rate: number | null;
  estimated_ad_cost_euro: number | null;
  estimated_cpa_euro: number | null;
  estimated_revenue_dzd: number | null;
  hot_score: number | null;
  raw_json?: string;
};

type DailyWatchRow = ProductListRow & {
  hostname: string;
  daily_sold: number;
  daily_visits: number;
  daily_qty_delta: number;
  daily_conversion_rate: number;
  daily_ad_cost_euro: number;
  daily_cpa_euro: number | null;
  daily_revenue_dzd: number;
};

type AnalyzedProduct = {
  id: string;
  name: string;
  price: number;
  oldPrice: number | null;
  qty: number;
  sold: number;
  visits: number;
  directViews: number;
  facebookViews: number;
  instagramViews: number;
  sku: string | null;
  url: string | null;
  image: string | null;
  gallery: string[];
  timestamp: string | null;
  conversionRate: number;
  estimatedAdCostEuro: number;
  estimatedCpaEuro: number | null;
  estimatedRevenueDzd: number;
  hotScore: number;
};

type AppSettings = {
  adCostPerVisitEuro: number;
};

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};
const FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_SETTINGS: AppSettings = {
  adCostPerVisitEuro: 0.04
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    try {
      await ensureSchema(env);
      if (request.method === "GET" && url.pathname === "/") return htmlResponse(renderDashboard());
      if (request.method === "GET" && ["/winners", "/settings", "/scan", "/stores", "/daily-watch", "/winning-products", "/reports", "/alerts"].includes(url.pathname)) {
        return htmlResponse(renderDashboard());
      }
      if (request.method === "GET" && url.pathname.startsWith("/products/")) return htmlResponse(renderDashboard());
      if (request.method === "GET" && url.pathname === "/api/stores") return json(await listStores(env));
      if (request.method === "POST" && url.pathname === "/api/stores") return json(await addStore(request, env), 201);
      if (request.method === "GET" && url.pathname === "/api/settings") return json(await getSettings(env));
      if (request.method === "PUT" && url.pathname === "/api/settings") return json(await updateSettings(request, env));
      if (request.method === "POST" && url.pathname === "/api/scan") return json(await previewStoreScan(request));
      if (request.method === "POST" && url.pathname === "/api/store-scan") return json(await previewStoreScan(request));
      if (request.method === "GET" && url.pathname === "/api/daily-watch") return json(await listDailyWatch(env, url));
      if (request.method === "POST" && url.pathname === "/api/daily-watch/refresh") return json(await refreshDailyWatch(env));
      if (request.method === "POST" && url.pathname.startsWith("/api/stores/") && url.pathname.endsWith("/scan")) {
        const storeId = decodeURIComponent(url.pathname.replace("/api/stores/", "").replace("/scan", ""));
        return json(await scanStoreById(env, storeId));
      }
      if (request.method === "POST" && url.pathname === "/api/profitable-products") {
        return json(await saveProfitableProduct(request, env), 201);
      }
      if (request.method === "GET" && url.pathname === "/api/products") return json(await listProducts(env, url));
      if (request.method === "GET" && url.pathname === "/api/products/export.csv") {
        return csvResponse(toCsv(await listProducts(env, url)));
      }
      if (request.method === "GET" && url.pathname === "/api/products/export.json") {
        return json(await listProducts(env, url));
      }
      if (request.method === "GET" && url.pathname.startsWith("/api/products/")) {
        const productId = decodeURIComponent(url.pathname.replace("/api/products/", ""));
        return json(await getProductDetail(env, productId));
      }
      if (request.method === "DELETE" && url.pathname.startsWith("/api/products/")) {
        const productId = decodeURIComponent(url.pathname.replace("/api/products/", ""));
        return json(await deleteProduct(env, productId));
      }
      if (request.method === "POST" && url.pathname.startsWith("/api/products/") && url.pathname.endsWith("/winner")) {
        const productId = decodeURIComponent(url.pathname.replace("/api/products/", "").replace("/winner", ""));
        return json(await markProductAsWinner(env, productId));
      }
      if (request.method === "DELETE" && url.pathname.startsWith("/api/stores/")) {
        const storeId = decodeURIComponent(url.pathname.replace("/api/stores/", ""));
        return json(await deleteStore(env, storeId));
      }

      return json({ error: "Not found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected error";
      return json({ error: message }, 400);
    }
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    await ensureSchema(env);
    await refreshWinnerProductUrls(env);
    const stores = await listStores(env);
    for (const store of stores) {
      try {
        await refreshWatchedStoreProducts(env, store);
      } catch (error) {
        console.error("Daily scan failed", store.url, error);
      }
    }
  }
};

async function ensureSchema(env: Env): Promise<void> {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      url TEXT NOT NULL UNIQUE,
      hostname TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_scan_at TEXT
    )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS products (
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
    )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS product_snapshots (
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
    )`
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  ).run();
  await env.DB.prepare("ALTER TABLE products ADD COLUMN is_winner INTEGER NOT NULL DEFAULT 1").run().catch(() => undefined);
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_products_is_winner ON products(is_winner)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_snapshots_product_scanned ON product_snapshots(product_id, scanned_at DESC)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_snapshots_scanned ON product_snapshots(scanned_at DESC)").run();
}

async function addStore(request: Request, env: Env): Promise<StoreRow> {
  const body = await readJson<{ url?: string }>(request);
  const target = normalizeTargetUrl(body.url);
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT * FROM stores WHERE url = ?").bind(target.toString()).first<StoreRow>();

  if (existing) return existing;

  const store: StoreRow = {
    id: crypto.randomUUID(),
    url: target.toString(),
    hostname: target.hostname,
    created_at: now,
    last_scan_at: null
  };

  await env.DB.prepare(
    "INSERT INTO stores (id, url, hostname, created_at, last_scan_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(store.id, store.url, store.hostname, store.created_at, store.last_scan_at)
    .run();

  return store;
}

async function listStores(env: Env): Promise<StoreListRow[]> {
  const result = await env.DB.prepare(
    `SELECT
       s.id, s.url, s.hostname, s.created_at, s.last_scan_at,
       SUM(CASE WHEN p.is_winner = 1 THEN 1 ELSE 0 END) AS saved_products,
       COUNT(p.id) AS tracked_products
     FROM stores s
     LEFT JOIN products p ON p.store_id = s.id
     GROUP BY s.id
     ORDER BY s.created_at DESC`
  ).all<StoreListRow>();
  return result.results;
}

async function getSettings(env: Env): Promise<AppSettings> {
  const row = await env.DB.prepare("SELECT value FROM app_settings WHERE key = ?")
    .bind("adCostPerVisitEuro")
    .first<{ value: string }>();
  const adCostPerVisitEuro = Number(row?.value ?? DEFAULT_SETTINGS.adCostPerVisitEuro);

  return {
    adCostPerVisitEuro: Number.isFinite(adCostPerVisitEuro) && adCostPerVisitEuro >= 0
      ? adCostPerVisitEuro
      : DEFAULT_SETTINGS.adCostPerVisitEuro
  };
}

async function updateSettings(request: Request, env: Env): Promise<AppSettings> {
  const body = await readJson<{ adCostPerVisitEuro?: unknown }>(request);
  const adCostPerVisitEuro = Number(body.adCostPerVisitEuro);
  if (!Number.isFinite(adCostPerVisitEuro) || adCostPerVisitEuro < 0) {
    throw new Error("تكلفة الزيارة يجب أن تكون رقمًا موجبًا أو صفر");
  }

  await env.DB.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  )
    .bind("adCostPerVisitEuro", String(adCostPerVisitEuro), new Date().toISOString())
    .run();

  return { adCostPerVisitEuro };
}

async function scanFromRequest(request: Request, env: Env): Promise<{ store: StoreRow; scannedAt: string; products: number }> {
  const body = await readJson<{ url?: string; storeId?: string }>(request);
  let store: StoreRow | null = null;

  if (body.storeId) {
    store = await env.DB.prepare("SELECT * FROM stores WHERE id = ?").bind(body.storeId).first<StoreRow>();
    if (!store) throw new Error("Store not found");
  } else if (body.url) {
    store = await addStore(new Request("https://local", { method: "POST", body: JSON.stringify({ url: body.url }) }), env);
  }

  if (!store) throw new Error("url أو storeId مطلوب");
  return scanUrl(env, store.url, store.id);
}

async function scanStoreById(env: Env, storeId: string): Promise<{ store: StoreRow; scannedAt: string; products: number }> {
  const store = await env.DB.prepare("SELECT * FROM stores WHERE id = ?").bind(storeId).first<StoreRow>();
  if (!store) throw new Error("Store not found");
  return refreshWatchedStoreProducts(env, store);
}

async function scanUrl(env: Env, targetUrl: string, storeId: string): Promise<{ store: StoreRow; scannedAt: string; products: number }> {
  const { target, products } = await fetchAndParseProducts(targetUrl);
  const scannedAt = new Date().toISOString();

  for (const product of products) {
    await upsertProductSnapshot(env, storeId, product, scannedAt, true);
  }

  await env.DB.prepare("UPDATE stores SET last_scan_at = ? WHERE id = ?").bind(scannedAt, storeId).run();
  const store = await env.DB.prepare("SELECT * FROM stores WHERE id = ?").bind(storeId).first<StoreRow>();
  if (!store) throw new Error("Store disappeared after scan");

  return { store, scannedAt, products: products.length };
}

async function refreshWatchedStoreProducts(env: Env, store: StoreRow): Promise<{ store: StoreRow; scannedAt: string; products: number }> {
  const { products } = await fetchAndParseProducts(store.url);
  const scannedAt = new Date().toISOString();

  for (const product of products) {
    await upsertProductSnapshot(env, store.id, product, scannedAt, false);
  }

  await env.DB.prepare("UPDATE stores SET last_scan_at = ? WHERE id = ?").bind(scannedAt, store.id).run();
  const updated = await env.DB.prepare("SELECT * FROM stores WHERE id = ?").bind(store.id).first<StoreRow>();
  if (!updated) throw new Error("Store disappeared after scan");
  return { store: updated, scannedAt, products: products.length };
}

async function refreshWinnerProductUrls(env: Env): Promise<void> {
  const result = await env.DB.prepare(
    `SELECT p.*, st.url AS store_url
     FROM products p
     JOIN stores st ON st.id = p.store_id
     WHERE p.is_winner = 1 AND p.url IS NOT NULL AND p.url != ''
     ORDER BY p.last_seen_at ASC
     LIMIT 50`
  ).all<Record<string, unknown>>();

  for (const row of result.results) {
    const productUrl = textValue(row.url);
    const storeId = textValue(row.store_id);
    const externalId = textValue(row.external_id);
    if (!productUrl || !storeId || !externalId) continue;

    try {
      const { products } = await fetchAndParseProducts(productUrl);
      const product = pickTrackedProduct(products, externalId) ?? products[0];
      if (product) await upsertProductSnapshot(env, storeId, product, new Date().toISOString(), true);
    } catch (error) {
      console.error("Winner product tracking failed", productUrl, error);
    }
  }
}

function pickTrackedProduct(products: NormalizedProduct[], externalId: string): NormalizedProduct | null {
  return products.find((product) => product.id === externalId || product.sku === externalId) ?? null;
}

async function refreshDailyWatch(env: Env): Promise<{ stores: number; products: number }> {
  const stores = await listStores(env);
  let productCount = 0;
  for (const store of stores.slice(0, 10)) {
    const result = await refreshWatchedStoreProducts(env, store);
    productCount += result.products;
  }
  return { stores: Math.min(stores.length, 10), products: productCount };
}

async function previewStoreScan(request: Request): Promise<Record<string, unknown>> {
  const body = await readJson<{ url?: string }>(request);
  const { target, products } = await fetchAndParseProducts(body.url);
  const scannedAt = new Date().toISOString();
  const analyzed = products
    .map(toAnalyzedProduct)
    .filter((product) => product.sold > 0)
    .sort((a, b) => b.sold - a.sold || b.hotScore - a.hotScore || b.visits - a.visits);

  return {
    url: target.toString(),
    hostname: target.hostname,
    scannedAt,
    totalProducts: products.length,
    soldProducts: analyzed.length,
    products: analyzed
  };
}

async function saveProfitableProduct(request: Request, env: Env): Promise<{ saved: boolean; store: StoreRow; productId: string }> {
  const body = await readJson<{ url?: string; product?: Record<string, unknown> }>(request);
  const target = normalizeTargetUrl(body.url);
  if (!body.product) throw new Error("Product is required");

  const store = await addStore(new Request("https://local", { method: "POST", body: JSON.stringify({ url: target.toString() }) }), env);
  const product = coerceProductFromPreview(body.product, target);
  const scannedAt = new Date().toISOString();
  await upsertProductSnapshot(env, store.id, product, scannedAt);
  const saved = await env.DB.prepare("SELECT id FROM products WHERE store_id = ? AND external_id = ?")
    .bind(store.id, product.id)
    .first<{ id: string }>();

  if (!saved) throw new Error("Product was not saved");
  return { saved: true, store, productId: saved.id };
}

async function fetchAndParseProducts(targetUrl: string | undefined): Promise<{ target: URL; products: NormalizedProduct[] }> {
  const target = normalizeTargetUrl(targetUrl);
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(target.toString(), {
    headers: {
      "accept": "text/html,application/xhtml+xml",
      "user-agent": "FoorSpyAI/0.1 (+public HTML product analytics; one request per scan)"
    },
    redirect: "follow",
    signal
  });

  if (!response.ok) throw new Error(`Fetch failed: HTTP ${response.status}`);
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
    throw new Error("الرابط لا يعيد HTML صالحًا للتحليل");
  }

  const html = await response.text();
  return { target, products: extractProductsFromHtml(html, target.toString()) };
}

function toAnalyzedProduct(product: NormalizedProduct): AnalyzedProduct {
  const metrics = calculateMetrics(product);
  return {
    id: product.id,
    name: product.name,
    price: product.price,
    oldPrice: product.oldPrice,
    qty: product.qty,
    sold: metrics.sold,
    visits: product.visits,
    directViews: product.directViews,
    facebookViews: product.facebookViews,
    instagramViews: product.instagramViews,
    sku: product.sku,
    url: product.url,
    image: product.image,
    gallery: product.gallery,
    timestamp: product.timestamp,
    conversionRate: metrics.conversionRate,
    estimatedAdCostEuro: metrics.estimatedAdCostEuro,
    estimatedCpaEuro: metrics.estimatedCpaEuro,
    estimatedRevenueDzd: metrics.estimatedRevenueDzd,
    hotScore: metrics.hotScore
  };
}

function coerceProductFromPreview(input: Record<string, unknown>, baseUrl: URL): NormalizedProduct {
  const id = textValue(input.id) ?? textValue(input.external_id) ?? textValue(input.sku) ?? crypto.randomUUID();
  const url = textValue(input.url);
  const image = textValue(input.image);
  const gallery = Array.isArray(input.gallery) ? input.gallery.filter((item): item is string => typeof item === "string") : [];

  return {
    id,
    name: textValue(input.name) ?? "بدون اسم",
    price: numberFromUnknown(input.price),
    oldPrice: nullableNumberFromUnknown(input.oldPrice ?? input.old_price),
    qty: numberFromUnknown(input.qty),
    sold: nullableNumberFromUnknown(input.sold),
    visits: numberFromUnknown(input.visits),
    directViews: numberFromUnknown(input.directViews ?? input.direct_views),
    facebookViews: numberFromUnknown(input.facebookViews ?? input.facebook_views),
    instagramViews: numberFromUnknown(input.instagramViews ?? input.instagram_views),
    sku: textValue(input.sku),
    url: absolutize(url, baseUrl),
    image: absolutize(image, baseUrl),
    gallery: gallery.map((item) => absolutize(item, baseUrl)).filter((item): item is string => Boolean(item)),
    timestamp: textValue(input.timestamp),
    raw: input
  };
}

async function upsertProductSnapshot(env: Env, storeId: string, product: NormalizedProduct, scannedAt: string, isWinner = true): Promise<void> {
  const productId = crypto.randomUUID();
  const existing = await env.DB.prepare("SELECT id FROM products WHERE store_id = ? AND external_id = ?")
    .bind(storeId, product.id)
    .first<{ id: string }>();
  const finalProductId = existing?.id ?? productId;
  const previous = await env.DB.prepare(
    `SELECT sold, scanned_at FROM product_snapshots
     WHERE product_id = ?
     ORDER BY scanned_at DESC
     LIMIT 1`
  )
    .bind(finalProductId)
    .first<{ sold: number | null; scanned_at: string }>();

  const baseMetrics = calculateMetrics(product, calculateDailySoldVelocity(previous?.sold, previous?.scanned_at, product));

  await env.DB.prepare(
    `INSERT INTO products (id, store_id, external_id, name, sku, url, image, is_winner, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(store_id, external_id) DO UPDATE SET
       name = excluded.name,
       sku = excluded.sku,
       url = excluded.url,
       image = excluded.image,
       is_winner = CASE WHEN excluded.is_winner = 1 THEN 1 ELSE products.is_winner END,
       last_seen_at = excluded.last_seen_at`
  )
    .bind(finalProductId, storeId, product.id, product.name, product.sku, product.url, product.image, isWinner ? 1 : 0, scannedAt, scannedAt)
    .run();

  await env.DB.prepare(
    `INSERT INTO product_snapshots (
       id, product_id, scanned_at, price, old_price, qty, sold, visits,
       direct_views, facebook_views, instagram_views, conversion_rate,
       estimated_ad_cost_euro, estimated_cpa_euro, estimated_revenue_dzd,
       hot_score, raw_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      crypto.randomUUID(),
      finalProductId,
      scannedAt,
      product.price,
      product.oldPrice,
      product.qty,
      baseMetrics.sold,
      product.visits,
      product.directViews,
      product.facebookViews,
      product.instagramViews,
      baseMetrics.conversionRate,
      baseMetrics.estimatedAdCostEuro,
      baseMetrics.estimatedCpaEuro,
      baseMetrics.estimatedRevenueDzd,
      baseMetrics.hotScore,
      JSON.stringify(product.raw)
    )
    .run();
}

function calculateDailySoldVelocity(previousSold: number | null | undefined, previousScannedAt: string | undefined, product: NormalizedProduct): number {
  if (previousSold == null || !previousScannedAt) return 0;
  const currentSold = product.qty < 0 ? Math.abs(product.qty) : Math.max(0, product.sold ?? 0);
  const days = Math.max(1, (Date.now() - new Date(previousScannedAt).getTime()) / 86_400_000);
  return Math.max(0, currentSold - previousSold) / days;
}

async function listProducts(env: Env, url: URL): Promise<ProductListRow[]> {
  const search = `%${(url.searchParams.get("search") ?? "").trim()}%`;
  const storeId = url.searchParams.get("storeId");
  const sort = allowedSort(url.searchParams.get("sort"));
  const where = storeId
    ? "WHERE p.is_winner = 1 AND p.store_id = ? AND (p.name LIKE ? OR COALESCE(p.sku, '') LIKE ? OR p.external_id LIKE ?)"
    : "WHERE p.is_winner = 1 AND (p.name LIKE ? OR COALESCE(p.sku, '') LIKE ? OR p.external_id LIKE ?)";
  const binds = storeId ? [storeId, search, search, search] : [search, search, search];
  const result = await env.DB.prepare(
    `SELECT
       p.id AS product_id, p.store_id, st.url AS store_url, p.external_id, p.name, p.sku, p.url, p.image, p.last_seen_at,
       s.scanned_at, s.price, s.old_price, s.qty, s.sold, s.visits, s.direct_views,
       s.facebook_views, s.instagram_views, s.conversion_rate, s.estimated_ad_cost_euro,
       s.estimated_cpa_euro, s.estimated_revenue_dzd, s.hot_score, s.raw_json
     FROM products p
     JOIN stores st ON st.id = p.store_id
     LEFT JOIN product_snapshots s ON s.id = (
       SELECT id FROM product_snapshots WHERE product_id = p.id ORDER BY scanned_at DESC LIMIT 1
     )
     ${where}
     ORDER BY ${sort} DESC, p.last_seen_at DESC
     LIMIT 500`
  )
    .bind(...binds)
    .all<ProductListRow>();

  return result.results.map((row) => {
    const productCreatedAt = extractProductCreatedAt(row.raw_json);
    const { raw_json: _rawJson, ...publicRow } = row;
    return { ...publicRow, product_created_at: productCreatedAt };
  });
}

async function listDailyWatch(env: Env, url: URL): Promise<DailyWatchRow[]> {
  const search = `%${(url.searchParams.get("search") ?? "").trim()}%`;
  const sort = allowedDailySort(url.searchParams.get("sort"));
  const settings = await getSettings(env);
  const day = getAlgiersDayBounds();
  const result = await env.DB.prepare(
    `SELECT
       p.id AS product_id, p.store_id, st.url AS store_url, st.hostname, p.external_id, p.name, p.sku, p.url, p.image, p.last_seen_at,
       latest.scanned_at, latest.price, latest.old_price, latest.qty, latest.sold, latest.visits, latest.direct_views,
       latest.facebook_views, latest.instagram_views, latest.conversion_rate, latest.estimated_ad_cost_euro,
       latest.estimated_cpa_euro, latest.estimated_revenue_dzd, latest.hot_score, latest.raw_json,
       COALESCE(latest.sold, 0) - COALESCE(baseline.sold, first_today.sold, 0) AS daily_sold,
       COALESCE(latest.visits, 0) - COALESCE(baseline.visits, first_today.visits, 0) AS daily_visits,
       COALESCE(latest.qty, 0) - COALESCE(baseline.qty, first_today.qty, 0) AS daily_qty_delta
     FROM products p
     JOIN stores st ON st.id = p.store_id
     JOIN product_snapshots latest ON latest.id = (
       SELECT id FROM product_snapshots
       WHERE product_id = p.id AND scanned_at >= ? AND scanned_at < ?
       ORDER BY scanned_at DESC
       LIMIT 1
     )
     LEFT JOIN product_snapshots baseline ON baseline.id = (
       SELECT id FROM product_snapshots
       WHERE product_id = p.id AND scanned_at < ?
       ORDER BY scanned_at DESC
       LIMIT 1
     )
     LEFT JOIN product_snapshots first_today ON first_today.id = (
       SELECT id FROM product_snapshots
       WHERE product_id = p.id AND scanned_at >= ? AND scanned_at < ?
       ORDER BY scanned_at ASC
       LIMIT 1
     )
     WHERE (p.name LIKE ? OR COALESCE(p.sku, '') LIKE ? OR p.external_id LIKE ?)
       AND (COALESCE(latest.sold, 0) - COALESCE(baseline.sold, first_today.sold, 0)) > 0
     ORDER BY ${sort} DESC, latest.scanned_at DESC
     LIMIT 500`
  )
    .bind(day.start, day.end, day.start, day.start, day.end, search, search, search)
    .all<DailyWatchRow>();

  return result.results.map((row) => {
    const dailySold = Math.max(0, num(row.daily_sold));
    const dailyVisits = Math.max(0, num(row.daily_visits));
    const price = Math.max(0, num(row.price));
    const dailyAdCost = dailyVisits * settings.adCostPerVisitEuro;
    const productCreatedAt = extractProductCreatedAt(row.raw_json);
    const { raw_json: _rawJson, ...publicRow } = row;
    return {
      ...publicRow,
      product_created_at: productCreatedAt,
      daily_sold: dailySold,
      daily_visits: dailyVisits,
      daily_qty_delta: num(row.daily_qty_delta),
      daily_conversion_rate: dailyVisits > 0 ? dailySold / dailyVisits : 0,
      daily_ad_cost_euro: dailyAdCost,
      daily_cpa_euro: dailySold > 0 ? dailyAdCost / dailySold : null,
      daily_revenue_dzd: dailySold * price
    };
  });
}

async function getProductDetail(env: Env, productId: string): Promise<Record<string, unknown>> {
  const product = await env.DB.prepare(
    `SELECT p.*, st.url AS store_url, st.hostname
     FROM products p JOIN stores st ON st.id = p.store_id
     WHERE p.id = ?`
  )
    .bind(productId)
    .first<Record<string, unknown>>();
  if (!product) throw new Error("Product not found");

  const snapshots = await env.DB.prepare(
    `SELECT * FROM product_snapshots
     WHERE product_id = ?
     ORDER BY scanned_at DESC
     LIMIT 30`
  )
    .bind(productId)
    .all<Record<string, unknown>>();
  const latest = snapshots.results[0];
  const previous = snapshots.results[1];

  return {
    product,
    latest,
    previous,
    deltas: {
      sold: num(latest?.sold) - num(previous?.sold),
      visits: num(latest?.visits) - num(previous?.visits),
      qty: num(latest?.qty) - num(previous?.qty)
    },
    snapshots: snapshots.results
  };
}

async function deleteProduct(env: Env, productId: string): Promise<{ deleted: boolean; productId: string }> {
  const existing = await env.DB.prepare("SELECT id FROM products WHERE id = ?").bind(productId).first<{ id: string }>();
  if (!existing) throw new Error("Product not found");

  await env.DB.batch([
    env.DB.prepare("DELETE FROM product_snapshots WHERE product_id = ?").bind(productId),
    env.DB.prepare("DELETE FROM products WHERE id = ?").bind(productId)
  ]);

  return { deleted: true, productId };
}

async function markProductAsWinner(env: Env, productId: string): Promise<{ saved: boolean; productId: string }> {
  const existing = await env.DB.prepare("SELECT id FROM products WHERE id = ?").bind(productId).first<{ id: string }>();
  if (!existing) throw new Error("Product not found");
  await env.DB.prepare("UPDATE products SET is_winner = 1 WHERE id = ?").bind(productId).run();
  return { saved: true, productId };
}

async function deleteStore(env: Env, storeId: string): Promise<{ deleted: boolean; storeId: string }> {
  const existing = await env.DB.prepare("SELECT id FROM stores WHERE id = ?").bind(storeId).first<{ id: string }>();
  if (!existing) throw new Error("Store not found");

  await env.DB.batch([
    env.DB.prepare("DELETE FROM product_snapshots WHERE product_id IN (SELECT id FROM products WHERE store_id = ?)").bind(storeId),
    env.DB.prepare("DELETE FROM products WHERE store_id = ?").bind(storeId),
    env.DB.prepare("DELETE FROM stores WHERE id = ?").bind(storeId)
  ]);

  return { deleted: true, storeId };
}

function allowedSort(value: string | null): string {
  const map: Record<string, string> = {
    sold: "COALESCE(s.sold, 0)",
    visits: "COALESCE(s.visits, 0)",
    conversionRate: "COALESCE(s.conversion_rate, 0)",
    hotScore: "COALESCE(s.hot_score, 0)",
    scannedAt: "COALESCE(s.scanned_at, '')"
  };
  return map[value ?? ""] ?? map.hotScore;
}

function allowedDailySort(value: string | null): string {
  const map: Record<string, string> = {
    dailySold: "daily_sold",
    dailyVisits: "daily_visits",
    dailyConversionRate: "CASE WHEN (COALESCE(latest.visits, 0) - COALESCE(baseline.visits, first_today.visits, 0)) > 0 THEN (COALESCE(latest.sold, 0) - COALESCE(baseline.sold, first_today.sold, 0)) * 1.0 / (COALESCE(latest.visits, 0) - COALESCE(baseline.visits, first_today.visits, 0)) ELSE 0 END",
    hotScore: "COALESCE(latest.hot_score, 0)",
    scannedAt: "COALESCE(latest.scanned_at, '')"
  };
  return map[value ?? ""] ?? map.dailySold;
}

function getAlgiersDayBounds(now = new Date()): { start: string; end: string } {
  const offsetMs = 60 * 60 * 1000;
  const local = new Date(now.getTime() + offsetMs);
  const startLocalUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 0, 0, 0, 0);
  const start = new Date(startLocalUtc - offsetMs);
  const end = new Date(start.getTime() + 86_400_000);
  return { start: start.toISOString(), end: end.toISOString() };
}

function normalizeTargetUrl(value: string | undefined): URL {
  if (!value?.trim()) throw new Error("URL مطلوب");
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP/HTTPS URLs are supported");
  url.hash = "";
  return url;
}

function textValue(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function numberFromUnknown(value: unknown): number {
  return nullableNumberFromUnknown(value) ?? 0;
}

function nullableNumberFromUnknown(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.replace(/[^\d,.-]/g, "").replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function absolutize(value: string | null, baseUrl: URL): string | null {
  if (!value) return null;
  try {
    return new URL(value, baseUrl.origin).toString();
  } catch {
    return value;
  }
}

function extractProductCreatedAt(rawJson: string | undefined): string | null {
  if (!rawJson) return null;
  try {
    const raw = JSON.parse(rawJson) as Record<string, unknown>;
    return (
      inferProductCreatedAt(raw) ??
      normalizeProductTimestamp(raw.timestamp ?? raw.createdAt ?? raw.created_at ?? raw.timeStamp ?? raw.updatedAt)
    );
  } catch {
    return null;
  }
}

function normalizeProductTimestamp(value: unknown): string | null {
  if (typeof value === "object" && value !== null && "_seconds" in value) {
    const seconds = (value as { _seconds?: unknown })._seconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value > 10_000_000_000 ? value : value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

async function readJson<T extends Record<string, unknown>>(request: Request): Promise<T> {
  return request.json().catch(() => ({})) as Promise<T>;
}

function toCsv(rows: ProductListRow[]): string {
  const headers = [
    "name",
    "external_id",
    "sku",
    "product_created_at",
    "price",
    "old_price",
    "qty",
    "sold",
    "visits",
    "direct_views",
    "facebook_views",
    "instagram_views",
    "conversion_rate",
    "estimated_ad_cost_euro",
    "estimated_cpa_euro",
    "estimated_revenue_dzd",
    "hot_score",
    "url",
    "store_url",
    "scanned_at"
  ] as const;

  return [
    headers.join(","),
    ...rows.map((row) => headers.map((key) => csvCell(row[key])).join(","))
  ].join("\n");
}

function csvCell(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, "\"\"")}"`;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}

function htmlResponse(html: string): Response {
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}

function csvResponse(csv: string): Response {
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": "attachment; filename=\"foorspy-products.csv\"",
      "cache-control": "no-store"
    }
  });
}

function renderDashboard(): string {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>FoorSpy AI - منصة تحليل المنتجات</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Tajawal:wght@400;500;700;800;900&display=swap" rel="stylesheet">
  <style>
    :root {
      --primary: #3f775f;
      --primary-dark: #14201f;
      --primary-light: #eaf3ef;
      --accent: #B89B5E;
      --background: #f7f7f3;
      --card: #ffffff;
      --text: #111827;
      --muted: #6b7280;
      --border: #e5e7eb;
      --danger: #b42318;
      --success: #16a34a;
      --sidebar-bg: #0c1715;
      --sidebar-hover: #162824;
      --shadow-sm: 0 1px 2px rgba(0,0,0,0.04), 0 1px 4px rgba(0,0,0,0.04);
      --shadow: 0 1px 3px rgba(0,0,0,0.04), 0 8px 24px rgba(0,0,0,0.06);
      --shadow-lg: 0 4px 12px rgba(0,0,0,0.05), 0 20px 48px rgba(0,0,0,0.08);
      --radius: 16px;
      --radius-lg: 24px;
      --radius-sm: 10px;
      --font: 'Tajawal', 'Inter', ui-sans-serif, system-ui, -apple-system, sans-serif;
    }
    * { box-sizing:border-box; margin:0; padding:0; }
    body {
      font-family: var(--font);
      background: var(--background);
      color: var(--text);
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
    }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: #d1d5db; border-radius: 999px; }
    ::-webkit-scrollbar-thumb:hover { background: #9ca3af; }
    .appShell { display:flex; min-height:100vh; width:100%; }
    a { color:var(--primary); text-decoration:none; }
    a:hover { opacity:0.8; }
    button { cursor:pointer; font-family:var(--font); border:none; outline:none; }
    input, select { font-family:var(--font); outline:none; }
    /* Sidebar - always on the right in RTL */
    .sidebar {
      width:280px;
      flex-shrink:0;
      height:100vh;
      position:sticky;
      top:0;
      background: linear-gradient(180deg, #0c1715 0%, #14201f 50%, #0f1a18 100%);
      padding:24px 16px;
      display:flex;
      flex-direction:column;
      gap:4px;
      overflow-y:auto;
      z-index:30;
    }
    .sideLogo {
      display:flex;
      align-items:center;
      gap:12px;
      padding:8px 12px;
      margin-bottom:12px;
    }
    .sideLogoIcon {
      width:42px;
      height:42px;
      display:grid;
      place-items:center;
      border-radius:var(--radius-sm);
      background:linear-gradient(135deg, var(--primary), #2a5a49);
      color:#fff;
      font-weight:900;
      font-size:18px;
      flex-shrink:0;
    }
    .sideLogoText h1 { color:#fff; font-size:20px; font-weight:800; margin:0; line-height:1.2; }
    .sideLogoText span { color:#9caab5; font-size:11px; display:block; }
    .sideNav { display:grid; gap:2px; padding:4px 0; }
    .sideNav a {
      display:flex;
      align-items:center;
      gap:12px;
      padding:10px 14px;
      border-radius:var(--radius-sm);
      color:#bcc9d4;
      font-size:14px;
      font-weight:500;
      text-decoration:none;
      transition:all 0.15s ease;
    }
    .sideNav a:hover, .sideNav a.active {
      background:rgba(63,119,95,0.2);
      color:#fff;
    }
    .sideNav a.active { background:var(--primary); color:#fff; font-weight:700; }
    .sideNav a svg { width:20px; height:20px; flex-shrink:0; opacity:0.8; }
    .sideNav a.active svg { opacity:1; }
    .sideDivider { border:none; border-top:1px solid rgba(255,255,255,0.08); margin:8px 0; }
    .sideCta {
      margin:8px 0;
      padding:12px 16px;
      background:linear-gradient(135deg, var(--primary), #2a5a49);
      color:#fff;
      border-radius:var(--radius-sm);
      font-size:14px;
      font-weight:700;
      display:flex;
      align-items:center;
      justify-content:center;
      gap:8px;
      transition:all 0.2s ease;
      border:none;
      width:100%;
    }
    .sideCta:hover { background:linear-gradient(135deg, #4a8f72, #3f775f); transform:translateY(-1px); box-shadow:0 4px 12px rgba(63,119,95,0.3); }
    .sideStats { margin-top:4px; display:grid; gap:6px; padding:8px 4px; }
    .sideStat {
      display:flex;
      align-items:center;
      gap:10px;
      padding:8px 10px;
      border-radius:var(--radius-sm);
      background:rgba(255,255,255,0.04);
    }
    .sideStatIcon {
      width:32px;
      height:32px;
      display:grid;
      place-items:center;
      border-radius:8px;
      background:rgba(63,119,95,0.2);
      color:#93e0bd;
      font-size:14px;
      font-weight:700;
    }
    .sideStatInfo span { display:block; color:#8d9fae; font-size:11px; }
    .sideStatInfo strong { display:block; color:#fff; font-size:16px; font-weight:700; direction:ltr; text-align:right; margin-top:1px; }
    /* Main Content */
    .mainContent { flex:1; min-width:0; display:flex; flex-direction:column; }
    /* Header */
    .header {
      position:sticky;
      top:0;
      z-index:20;
      display:flex;
      align-items:center;
      justify-content:space-between;
      gap:16px;
      padding:16px 28px;
      background:rgba(247,247,243,0.85);
      backdrop-filter:blur(16px);
      border-bottom:1px solid var(--border);
    }
    .headerTitle { display:flex; flex-direction:column; }
    .headerTitle h2 { font-size:20px; font-weight:800; margin:0; }
    .headerTitle span { color:var(--muted); font-size:13px; margin-top:2px; }
    .headerActions { display:flex; align-items:center; gap:10px; }
    .headerBtn {
      width:40px;
      height:40px;
      display:grid;
      place-items:center;
      border-radius:var(--radius-sm);
      background:var(--card);
      border:1px solid var(--border);
      color:var(--muted);
      transition:all 0.15s ease;
      box-shadow:var(--shadow-sm);
    }
    .headerBtn:hover { border-color:var(--primary); color:var(--primary); }
    .mobileMenuBtn { display:none !important; }
    @media (max-width:1100px) {
      .mobileMenuBtn { display:grid !important; }
    }
    .content { flex:1; max-width:1360px; width:100%; margin:0 auto; padding:24px 28px; }
    /* Views */
    .view { display:none; }
    .view.active { display:block; }
    /* Dashboard Grid */
    .dashScan {
      background:var(--card);
      border-radius:var(--radius-lg);
      padding:24px;
      box-shadow:var(--shadow);
      margin-bottom:24px;
      display:flex;
      align-items:center;
      gap:20px;
    }
    .dashScanIcon {
      width:56px;
      height:56px;
      display:grid;
      place-items:center;
      border-radius:var(--radius-sm);
      background:var(--primary-light);
      color:var(--primary);
      flex-shrink:0;
    }
    .dashScanForm { flex:1; display:flex; gap:10px; align-items:center; }
    .dashScanForm input {
      flex:1;
      height:46px;
      padding:0 16px;
      border:2px solid var(--border);
      border-radius:var(--radius-sm);
      background:#fafafa;
      font-size:14px;
      color:var(--text);
      transition:border-color 0.15s ease;
    }
    .dashScanForm input:focus { border-color:var(--primary); background:#fff; }
    .btnPrimary {
      height:46px;
      padding:0 24px;
      background:linear-gradient(135deg, var(--primary), #2a5a49);
      color:#fff;
      border-radius:var(--radius-sm);
      font-weight:700;
      font-size:14px;
      transition:all 0.2s ease;
      white-space:nowrap;
    }
    .btnPrimary:hover { background:linear-gradient(135deg, #4a8f72, var(--primary)); transform:translateY(-1px); box-shadow:0 4px 12px rgba(63,119,95,0.3); }
    .btnSecondary {
      height:46px;
      padding:0 20px;
      background:var(--card);
      color:var(--text);
      border:2px solid var(--border);
      border-radius:var(--radius-sm);
      font-weight:600;
      font-size:14px;
      transition:all 0.15s ease;
      white-space:nowrap;
    }
    .btnSecondary:hover { border-color:var(--primary); color:var(--primary); }
    .btnSmall {
      height:34px;
      padding:0 14px;
      font-size:12px;
      border-radius:8px;
    }
    .btnDanger {
      height:34px;
      padding:0 14px;
      background:#fef2f2;
      color:var(--danger);
      border:1px solid #fecaca;
      border-radius:8px;
      font-size:12px;
      font-weight:600;
    }
    .btnDanger:hover { background:#fee2e2; }
    .btnText {
      background:none;
      color:var(--primary);
      font-weight:600;
      font-size:13px;
      padding:4px 8px;
      border-radius:6px;
    }
    .btnText:hover { background:var(--primary-light); }
    /* KPI Cards */
    .kpiGrid { display:grid; grid-template-columns:repeat(4,1fr); gap:16px; margin-bottom:24px; }
    .kpiCard {
      background:var(--card);
      border-radius:var(--radius);
      padding:20px;
      box-shadow:var(--shadow);
      display:flex;
      flex-direction:column;
      gap:4px;
      transition:all 0.2s ease;
    }
    .kpiCard:hover { transform:translateY(-2px); box-shadow:var(--shadow-lg); }
    .kpiHeader { display:flex; align-items:center; justify-content:space-between; }
    .kpiIcon {
      width:44px;
      height:44px;
      display:grid;
      place-items:center;
      border-radius:var(--radius-sm);
    }
    .kpiLabel { color:var(--muted); font-size:13px; font-weight:500; }
    .kpiValue { font-size:28px; font-weight:800; line-height:1.2; direction:ltr; text-align:right; }
    .kpiTrend { font-size:12px; color:var(--success); font-weight:500; margin-top:2px; }
    /* Chart + Top Products row */
    .dashRow { display:grid; grid-template-columns:1fr 1fr; gap:20px; margin-bottom:24px; }
    .chartCard {
      background:var(--card);
      border-radius:var(--radius-lg);
      padding:24px;
      box-shadow:var(--shadow);
    }
    .chartHeader { display:flex; align-items:center; justify-content:space-between; margin-bottom:20px; }
    .chartHeader h3 { font-size:16px; font-weight:700; margin:0; }
    .chartFilter select {
      height:34px;
      padding:0 12px;
      border:1px solid var(--border);
      border-radius:8px;
      background:var(--card);
      color:var(--text);
      font-size:13px;
      font-weight:500;
      cursor:pointer;
    }
    .chartArea { width:100%; height:200px; position:relative; }
    .chartArea svg { width:100%; height:100%; }
    .chartPlaceholder {
      width:100%;
      height:200px;
      display:flex;
      align-items:center;
      justify-content:center;
      color:var(--muted);
      font-size:14px;
      border-radius:var(--radius-sm);
      background:#fafafa;
      border:1px dashed var(--border);
    }
    /* Top Products */
    .topProductsCard {
      background:var(--card);
      border-radius:var(--radius-lg);
      padding:24px;
      box-shadow:var(--shadow);
    }
    .topProductsHeader { display:flex; align-items:center; justify-content:space-between; margin-bottom:16px; }
    .topProductsHeader h3 { font-size:16px; font-weight:700; margin:0; }
    .productTable { width:100%; border-collapse:collapse; }
    .productTable th {
      text-align:right;
      padding:10px 8px;
      font-size:11px;
      font-weight:600;
      color:var(--muted);
      text-transform:uppercase;
      letter-spacing:0.03em;
      border-bottom:1px solid var(--border);
    }
    .productTable td {
      padding:10px 8px;
      font-size:13px;
      border-bottom:1px solid #f3f4f6;
      vertical-align:middle;
    }
    .productTable tr:last-child td { border-bottom:none; }
    .productTable tr:hover td { background:#fafafa; }
    .rankBadge {
      display:inline-flex;
      width:24px;
      height:24px;
      align-items:center;
      justify-content:center;
      border-radius:6px;
      font-weight:800;
      font-size:11px;
    }
    .rankBadge.gold { background:#fef3c7; color:#d97706; }
    .rankBadge.silver { background:#f1f5f9; color:#475569; }
    .rankBadge.bronze { background:#fed7aa; color:#c2410c; }
    .rankBadge.default { background:var(--primary-light); color:var(--primary); }
    .prodInfo { display:flex; align-items:center; gap:10px; }
    .prodThumb {
      width:36px;
      height:36px;
      border-radius:8px;
      object-fit:cover;
      background:#f3f4f6;
      border:1px solid var(--border);
      flex-shrink:0;
    }
    .prodName { font-weight:600; font-size:13px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:160px; }
    .prodName span { display:block; font-weight:400; color:var(--muted); font-size:11px; direction:ltr; text-align:right; }
    .hotScoreBadge {
      display:inline-flex;
      min-width:32px;
      padding:2px 10px;
      height:24px;
      align-items:center;
      justify-content:center;
      border-radius:999px;
      background:var(--primary-light);
      color:var(--primary);
      font-weight:700;
      font-size:12px;
    }
    /* Active Stores */
    .storesSection { margin-bottom:24px; }
    .storesSection h3 { font-size:16px; font-weight:700; margin-bottom:16px; }
    .storeGrid { display:grid; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); gap:14px; }
    .storeCard {
      background:var(--card);
      border-radius:var(--radius);
      padding:18px;
      box-shadow:var(--shadow);
      display:flex;
      flex-direction:column;
      gap:10px;
      transition:all 0.2s ease;
    }
    .storeCard:hover { transform:translateY(-2px); box-shadow:var(--shadow-lg); }
    .storeTop { display:flex; align-items:center; gap:12px; }
    .storeLogo {
      width:44px;
      height:44px;
      border-radius:var(--radius-sm);
      background:var(--primary-light);
      color:var(--primary);
      display:grid;
      place-items:center;
      font-weight:800;
      font-size:16px;
      flex-shrink:0;
    }
    .storeInfo { flex:1; min-width:0; }
    .storeName { font-weight:700; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .storeStatus {
      display:inline-flex;
      align-items:center;
      gap:4px;
      font-size:11px;
      font-weight:600;
      padding:2px 8px;
      border-radius:999px;
    }
    .storeStatus.online { background:#dcfce7; color:#16a34a; }
    .storeStatus.offline { background:#f3f4f6; color:var(--muted); }
    .storeStatusDot { width:5px; height:5px; border-radius:50%; background:currentColor; }
    .storeStats { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
    .storeStat {
      display:flex;
      flex-direction:column;
      align-items:center;
      padding:8px;
      border-radius:8px;
      background:#fafafa;
    }
    .storeStat span { color:var(--muted); font-size:10px; }
    .storeStat strong { font-size:15px; font-weight:700; direction:ltr; }
    .storeActions { display:flex; gap:6px; }
    .storeActions button { flex:1; }
    /* Settings Card */
    .settingsWrap { max-width:600px; }
    .settingsCard {
      background:var(--card);
      border-radius:var(--radius-lg);
      padding:28px;
      box-shadow:var(--shadow);
    }
    .settingsCard h3 { font-size:18px; font-weight:700; margin-bottom:6px; }
    .settingsCard p { color:var(--muted); font-size:13px; margin-bottom:20px; line-height:1.6; }
    .settingsField { margin-bottom:16px; }
    .settingsField label { display:block; font-size:13px; font-weight:600; margin-bottom:6px; color:var(--text); }
    .settingsField input {
      width:100%;
      height:46px;
      padding:0 16px;
      border:2px solid var(--border);
      border-radius:var(--radius-sm);
      background:#fafafa;
      font-size:15px;
      color:var(--text);
      transition:border-color 0.15s ease;
    }
    .settingsField input:focus { border-color:var(--primary); background:#fff; }
    .settingsStatus { margin-top:12px; font-size:13px; min-height:20px; }
    .settingsStatus.success { color:var(--success); }
    .settingsStatus.error { color:var(--danger); }
    /* Existing tables */
    .sectionTitle { display:flex; align-items:end; justify-content:space-between; gap:12px; margin:24px 0 12px; }
    .sectionTitle h2 { margin:0; font-size:18px; font-weight:700; }
    .sectionTitle span { color:var(--muted); font-size:13px; }
    .notice { margin:0 0 16px; color:var(--muted); min-height:22px; font-size:13px; }
    .grid { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:12px; margin-bottom:16px; }
    .toolbar {
      display:flex;
      gap:10px;
      padding:16px 20px;
      background:var(--card);
      border-radius:var(--radius);
      box-shadow:var(--shadow);
      margin-bottom:16px;
      align-items:center;
      flex-wrap:wrap;
    }
    .toolbar input { flex:1; min-width:160px; height:40px; padding:0 14px; border:1px solid var(--border); border-radius:var(--radius-sm); font-size:13px; }
    .toolbar select { height:40px; padding:0 12px; border:1px solid var(--border); border-radius:var(--radius-sm); font-size:13px; background:var(--card); cursor:pointer; }
    .tableWrap {
      background:var(--card);
      border-radius:var(--radius-lg);
      box-shadow:var(--shadow);
      overflow-x:auto;
      padding:4px;
    }
    .tableWrap table { width:100%; border-collapse:collapse; min-width:900px; }
    .tableWrap th, .tableWrap td { padding:12px 14px; text-align:right; font-size:13px; border-bottom:1px solid #f3f4f6; }
    .tableWrap th { background:#fafafa; font-size:11px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:0.03em; }
    .tableWrap tr:hover td { background:#fafafa; }
    .tableWrap tr:last-child td { border-bottom:none; }
    /* Store cell redesign */
    .storeCell { padding:8px 14px !important; }
    .storeCellTop { display:flex; align-items:center; gap:10px; }
    .storeFavicon {
      width:36px; height:36px; display:grid; place-items:center;
      border-radius:8px; background:var(--primary-light); color:var(--primary);
      font-weight:700; font-size:14px; flex-shrink:0;
    }
    .storeCellInfo { flex:1; min-width:0; display:flex; flex-direction:column; gap:4px; }
    .storeCellName { font-size:15px; font-weight:600; line-height:1.3; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
    .storeCellUrlWrap { display:flex; align-items:center; gap:4px; }
    .storeCellUrl {
      font-size:12px; color:var(--muted); text-decoration:none;
      white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:240px; direction:ltr; text-align:right;
    }
    .storeCellUrl:hover { color:var(--primary); text-decoration:underline; }
    .storeCopyBtn {
      width:24px; height:24px; display:grid; place-items:center;
      border-radius:4px; background:transparent; color:var(--muted);
      cursor:pointer; flex-shrink:0; padding:0; border:none;
    }
    .storeCopyBtn:hover { background:#f3f4f6; color:var(--text); }
    .storeDate { font-size:13px; color:var(--muted); white-space:nowrap; }
    .storeCount { font-size:14px; font-weight:600; direction:ltr; text-align:right; }
    .storeAction { white-space:nowrap; }
    .storeAction .btnSmall { height:30px; padding:0 12px; font-size:11px; }
    .storeAction .btnDanger { height:30px; width:30px; padding:0; font-size:14px; display:inline-grid; place-items:center; }
    @media (max-width:720px) {
      .storeCellUrl { max-width:100px; }
      .storeFavicon { width:30px; height:30px; font-size:12px; }
      .storeCellName { font-size:14px; }
    }
    .statCardMini {
      background:var(--card);
      border-radius:var(--radius);
      padding:16px;
      box-shadow:var(--shadow);
    }
    .statCardMini span { display:block; color:var(--muted); font-size:12px; }
    .statCardMini strong { display:block; margin-top:6px; font-size:24px; font-weight:800; }
    .scanPanel {
      background:var(--card);
      border-radius:var(--radius-lg);
      box-shadow:var(--shadow);
      overflow-x:auto;
      padding:4px;
      margin-bottom:24px;
    }
    .scanViewForm { margin-bottom:18px; }
    .scanSummary {
      display:grid;
      grid-template-columns:repeat(4,1fr);
      gap:10px;
      padding:16px;
      border-bottom:1px solid var(--border);
    }
    .scanSummary > div {
      background:#fafafa;
      border-radius:var(--radius-sm);
      padding:12px;
    }
    .scanSummary span { display:block; color:var(--muted); font-size:12px; }
    .scanSummary strong { display:block; margin-top:4px; font-size:20px; font-weight:800; direction:ltr; }
    .scanPanel table { width:100%; border-collapse:collapse; min-width:1200px; }
    .scanPanel th, .scanPanel td { padding:10px 12px; text-align:right; font-size:12px; border-bottom:1px solid #f3f4f6; }
    .scanPanel th { background:#fafafa; font-size:11px; font-weight:600; color:var(--muted); white-space:nowrap; }
    .scanPanel tr:hover td { background:#fafafa; }
    img.thumb { width:40px; height:40px; object-fit:cover; border-radius:8px; border:1px solid var(--border); background:#f3f4f6; }
    .nameCell { font-weight:600; font-size:13px; }
    .nameCell small { display:block; font-weight:400; color:var(--muted); font-size:11px; }
    .scoreBadge { display:inline-flex; min-width:32px; height:24px; align-items:center; justify-content:center; border-radius:999px; background:var(--primary-light); color:var(--primary); font-weight:700; font-size:11px; padding:0 10px; }
    .danger { color:var(--danger); font-weight:700; }
    .detail {
      background:var(--card);
      border-radius:var(--radius-lg);
      padding:24px;
      box-shadow:var(--shadow);
      margin-bottom:16px;
    }
    .detail h2 { font-size:18px; font-weight:700; margin:12px 0; }
    .detailGrid { display:grid; grid-template-columns:repeat(6,1fr); gap:10px; }
    .metric { border:1px solid var(--border); border-radius:var(--radius-sm); padding:12px; background:#fafafa; }
    .metric span { display:block; color:var(--muted); font-size:11px; }
    .metric strong { display:block; margin-top:4px; font-size:16px; font-weight:700; direction:ltr; }
    .emptyState { color:var(--muted); text-align:center; padding:24px; font-size:14px; }
    /* Overlay for mobile drawer */
    .sidebarOverlay {
      display:none;
      position:fixed;
      inset:0;
      background:rgba(0,0,0,0.4);
      z-index:40;
      opacity:0;
      transition:opacity 0.25s ease;
    }
    .sidebarOverlay.open { display:block; opacity:1; }
    /* Mobile sidebar drawer */
    @media (max-width:1100px) {
      .sidebar {
        position:fixed;
        top:0;
        inset-inline-end:-300px;
        height:100vh;
        width:280px;
        z-index:50;
        transition:inset-inline-end 0.3s ease;
        box-shadow:-4px 0 20px rgba(0,0,0,0.2);
      }
      .sidebar.open { inset-inline-end:0; }
      .sideCta { display:none; }
      .sideDivider { display:none; }
      .mobileMenuBtn { display:grid !important; }
      .sideStats { display:grid; }
      .kpiGrid { grid-template-columns:repeat(2,1fr); }
      .dashRow { grid-template-columns:1fr; }
      .header { padding:12px 16px; }
      .content { padding:16px; }
    }
    @media (max-width:720px) {
      .content { padding:12px; }
      .dashScan { flex-direction:column; padding:16px; }
      .dashScanForm { flex-direction:column; width:100%; }
      .dashScanForm input { width:100%; }
      .dashScanForm button { width:100%; }
      .kpiGrid { grid-template-columns:1fr; gap:12px; }
      .scanSummary { grid-template-columns:repeat(2,1fr); }
      .grid { grid-template-columns:repeat(2,1fr); }
      .detailGrid { grid-template-columns:repeat(2,1fr); }
      .toolbar { flex-direction:column; }
      .toolbar input { width:100%; }
      .storeGrid { grid-template-columns:1fr; }
    }
  </style>
</head>
<body>
  <div class="appShell">
    <!-- Sidebar first in DOM = appears on the RIGHT in RTL flex -->
    <aside class="sidebar" role="navigation" aria-label="القائمة الرئيسية">
      <div class="sideLogo">
        <div class="sideLogoIcon">FS</div>
        <div class="sideLogoText">
          <h1>FoorSpy AI</h1>
          <span>منصة تحليل المنتجات</span>
        </div>
      </div>
      <nav class="sideNav">
        <a href="/" data-view-link="dashboard" class="active">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
          لوحة التحكم
        </a>
        <a href="/scan" data-view-link="scan">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>
          الفحص الشامل
        </a>
        <a href="/stores" data-view-link="stores">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z"/><path d="m3 9 2.45-4.9A2 2 0 0 1 7.24 3h9.52a2 2 0 0 1 1.8 1.1L21 9"/><path d="M6 9h12"/></svg>
          المتاجر
        </a>
        <a href="/daily-watch" data-view-link="daily-watch">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="m7 14 4-4 3 3 5-6"/><path d="M18 7h1v1"/></svg>
          المراقبة اليومية
        </a>
        <a href="/winners" data-view-link="winners">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5C7 4 7 7 7 7"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5C17 4 17 7 17 7"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/></svg>
          المنتجات الرابحة
        </a>
        <a href="/winning-products" data-view-link="winning-products">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
          المنتجات المميزة
        </a>
        <a href="/reports" data-view-link="reports">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="20" x2="4" y2="8"/><line x1="9" y1="20" x2="9" y2="12"/><line x1="14" y1="20" x2="14" y2="4"/><line x1="19" y1="20" x2="19" y2="14"/></svg>
          التقارير
        </a>
        <a href="/alerts" data-view-link="alerts">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
          التنبيهات
        </a>
        <a href="/settings" data-view-link="settings">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          الإعدادات
        </a>
      </nav>
      <hr class="sideDivider">
      <button class="sideCta" type="button" data-view-link="scan">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        إضافة متجر جديد
      </button>
      <hr class="sideDivider">
      <div class="sideStats">
        <div class="sideStat">
          <div class="sideStatIcon">M</div>
          <div class="sideStatInfo"><span>المتاجر النشطة</span><strong id="sideActiveStores">0</strong></div>
        </div>
        <div class="sideStat">
          <div class="sideStatIcon">P</div>
          <div class="sideStatInfo"><span>إجمالي المنتجات</span><strong id="sideProducts">0</strong></div>
        </div>
        <div class="sideStat">
          <div class="sideStatIcon">S</div>
          <div class="sideStatInfo"><span>آخر فحص</span><strong id="sideLastScan">-</strong></div>
        </div>
      </div>
    </aside>
    <!-- Overlay for mobile sidebar -->
    <div class="sidebarOverlay" id="sidebarOverlay"></div>

    <main class="mainContent">
      <!-- Header -->
      <header class="header">
        <div class="headerTitle">
          <h2 id="viewTitle">لوحة التحكم</h2>
          <span id="viewSubtitle">منصة تحليل المنتجات والمنافسين لمتاجر Foorweb</span>
        </div>
        <div class="headerActions">
          <button class="headerBtn mobileMenuBtn" type="button" aria-label="القائمة" id="mobileMenuBtn" title="القائمة">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          </button>
          <button class="headerBtn" type="button" aria-label="تحديث" id="refreshBtn" title="تحديث">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
          </button>
          <button class="headerBtn" type="button" aria-label="إشعارات" title="الإشعارات">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
          </button>
          <button class="headerBtn" type="button" aria-label="الوضع الداكن" id="darkToggle" title="الوضع الداكن">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          </button>
        </div>
      </header>

      <div class="content">
        <!-- Notice -->
        <p class="notice" id="notice">الفحص الشامل مؤقت ولا يحفظ أي منتج إلا عند الضغط على حفظ كرابح.</p>

        <!-- ===== DASHBOARD VIEW ===== -->
        <section class="view active" data-view="dashboard">
          <!-- Scan Card -->
          <div class="dashScan">
            <div class="dashScanIcon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            </div>
            <form class="dashScanForm" id="addForm">
              <input id="urlInput" type="url" placeholder="أدخل رابط المتجر أو المنتج للفحص" required>
              <button class="btnPrimary" type="submit">فحص شامل</button>
              <button class="btnSecondary" type="button" id="updateAllStoresBtn">تحديث جميع المتاجر</button>
            </form>
          </div>

          <!-- KPI Cards -->
          <div class="kpiGrid">
            <div class="kpiCard">
              <div class="kpiHeader">
                <span class="kpiLabel">إجمالي المبيعات المقدرة</span>
                <div class="kpiIcon" style="background:#eaf3ef;color:var(--primary)">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>
                </div>
              </div>
              <div class="kpiValue" id="kpiSales">0 دج</div>
              <div class="kpiTrend" id="kpiSalesTrend">منتجات محفوظة: 0</div>
            </div>
            <div class="kpiCard">
              <div class="kpiHeader">
                <span class="kpiLabel">إجمالي الزيارات</span>
                <div class="kpiIcon" style="background:#dbeafe;color:#2563eb">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                </div>
              </div>
              <div class="kpiValue" id="kpiVisits">0</div>
              <div class="kpiTrend" id="kpiVisitsTrend">إجمالي الزيارات المقدرة</div>
            </div>
            <div class="kpiCard">
              <div class="kpiHeader">
                <span class="kpiLabel">متوسط معدل التحويل</span>
                <div class="kpiIcon" style="background:#fef3c7;color:#d97706">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
                </div>
              </div>
              <div class="kpiValue" id="kpiCR">0%</div>
              <div class="kpiTrend" id="kpiCRTrend">معدل التحويل الإجمالي</div>
            </div>
            <div class="kpiCard">
              <div class="kpiHeader">
                <span class="kpiLabel">متوسط تكلفة الاكتساب</span>
                <div class="kpiIcon" style="background:#fce4ec;color:#e11d48">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/></svg>
                </div>
              </div>
              <div class="kpiValue" id="kpiCPA">0.00 €</div>
              <div class="kpiTrend" id="kpiCPATrend">متوسط تكلفة الاكتساب</div>
            </div>
          </div>

          <!-- Chart + Top Products Row -->
          <div class="dashRow">
            <div class="chartCard">
              <div class="chartHeader">
                <h3>تطور المبيعات</h3>
                <div class="chartFilter">
                  <select id="chartRange">
                    <option value="7">آخر 7 أيام</option>
                    <option value="30">آخر 30 يوم</option>
                  </select>
                </div>
              </div>
              <div class="chartArea" id="chartContainer">
                <svg viewBox="0 0 600 200" preserveAspectRatio="none" id="chartSvg">
                  <rect x="0" y="0" width="600" height="200" fill="#fafafa" rx="8"/>
                  <text x="300" y="100" text-anchor="middle" fill="#9ca3af" font-size="13" font-family="Tajawal, sans-serif">جاري تحميل بيانات المبيعات...</text>
                </svg>
              </div>
            </div>
            <div class="topProductsCard">
              <div class="topProductsHeader">
                <h3>أفضل المنتجات</h3>
                <button class="btnText" type="button" data-view-link="winners">عرض الكل ←</button>
              </div>
              <table class="productTable">
                <thead>
                  <tr>
                    <th style="width:32px">#</th>
                    <th>المنتج</th>
                    <th>المبيعات</th>
                    <th>الزيارات</th>
                    <th>CR</th>
                    <th>CPA</th>
                    <th>التقييم</th>
                  </tr>
                </thead>
                <tbody id="topProductsBody"></tbody>
              </table>
            </div>
          </div>

          <!-- Active Stores -->
          <div class="storesSection">
            <h3>المتاجر النشطة</h3>
            <div class="storeGrid" id="activeStoreGrid"></div>
          </div>
        </section>

        <!-- ===== SCAN VIEW ===== -->
        <section class="view" data-view="scan">
          <div class="sectionTitle">
            <h2>فحص المتجر الشامل</h2>
            <span>يعرض المنتجات المباعة فقط، مرتبة حسب الأعلى بيعًا</span>
          </div>
          <div class="dashScan scanViewForm">
            <div class="dashScanIcon">
              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            </div>
            <form class="dashScanForm" id="scanForm">
              <input id="scanUrlInput" type="url" placeholder="أدخل رابط متجر عام للفحص بدون حفظ" required>
              <button class="btnPrimary" type="submit">فحص المتجر</button>
            </form>
          </div>
          <section class="scanPanel">
            <div class="scanSummary">
              <div><span>كل المنتجات المستخرجة</span><strong id="scanTotal">0</strong></div>
              <div><span>منتجات مباعة</span><strong id="scanSold">0</strong></div>
              <div><span>مجموع مبيعات النتائج</span><strong id="scanSoldSum">0</strong></div>
              <div><span>أفضل نتيجة مؤقتة</span><strong id="scanBest">-</strong></div>
            </div>
            <table>
              <thead>
                <tr>
                  <th class="col-image">الصورة</th><th class="col-name sortable" data-preview-sort="name">المنتج</th><th class="col-date sortable" data-preview-sort="timestamp">التاريخ</th><th class="col-price sortable" data-preview-sort="price">السعر</th><th class="col-qty sortable" data-preview-sort="qty">Qty</th><th class="col-sold sortable sorted-desc" data-preview-sort="sold">Sold</th><th class="col-visits sortable" data-preview-sort="visits">Visits</th><th class="col-cr sortable" data-preview-sort="conversionRate">CR</th><th class="col-cpa sortable" data-preview-sort="cpa">CPA</th><th class="col-hot sortable" data-preview-sort="hotScore">Hot</th><th class="col-sku sortable" data-preview-sort="sku">SKU</th><th class="col-link">الرابط</th><th class="col-action">حفظ</th>
                </tr>
              </thead>
              <tbody id="previewRows"></tbody>
            </table>
          </section>
        </section>

        <!-- ===== DAILY WATCH VIEW ===== -->
        <section class="view" data-view="daily-watch">
          <div class="sectionTitle">
            <h2>المراقبة اليومية للمتاجر</h2>
            <span>يعرض فقط المنتجات التي زادت مبيعاتها بين آخر فحصين للمتجر</span>
          </div>
          <div class="grid">
            <div class="statCardMini"><span>منتجات تحركت اليوم</span><strong id="dailyCount">0</strong></div>
            <div class="statCardMini"><span>مبيعات اليوم</span><strong id="dailySoldSum">0</strong></div>
            <div class="statCardMini"><span>زيارات اليوم</span><strong id="dailyVisitsSum">0</strong></div>
            <div class="statCardMini"><span>أفضل منتج اليوم</span><strong id="dailyBest">-</strong></div>
          </div>
          <div class="toolbar">
            <input id="dailySearchInput" placeholder="بحث بالاسم أو SKU">
            <select id="dailySortSelect">
              <option value="dailySold">مبيعات اليوم</option>
              <option value="dailyVisits">زيارات اليوم</option>
              <option value="dailyConversionRate">تحويل اليوم</option>
              <option value="hotScore">Hot Score</option>
            </select>
            <button class="btnSecondary btnSmall" type="button" id="refreshDailyWatchBtn">تحديث مراقبة المتاجر</button>
          </div>
          <div class="tableWrap">
            <table>
              <thead>
                <tr>
                  <th>الصورة</th><th>المنتج</th><th>المتجر</th><th>مبيعات اليوم</th><th>زيارات اليوم</th><th>CR اليوم</th><th>CPA اليوم</th><th>إجمالي Sold</th><th>Hot</th><th>آخر فحص</th><th>حفظ</th>
                </tr>
              </thead>
              <tbody id="dailyRows"></tbody>
            </table>
          </div>
        </section>

        <!-- ===== WINNERS VIEW ===== -->
        <section class="view" data-view="winners">
          <div class="sectionTitle">
            <h2>المنتجات الرابحة المحفوظة</h2>
            <span>هذه فقط المنتجات التي قررت حفظها في قاعدة البيانات</span>
          </div>
          <div class="grid">
            <div class="statCardMini"><span>عدد المنتجات المحفوظة</span><strong id="statProducts">0</strong></div>
            <div class="statCardMini"><span>مجموع مبيعات المحفوظة</span><strong id="statSold">0</strong></div>
            <div class="statCardMini"><span>مجموع زيارات المحفوظة</span><strong id="statVisits">0</strong></div>
            <div class="statCardMini"><span>أفضل منتج محفوظ</span><strong id="statBest">-</strong></div>
          </div>
          <div class="detail" id="detail"></div>
          <div class="toolbar">
            <input id="searchInput" placeholder="بحث بالاسم أو SKU">
            <select id="sortSelect">
              <option value="hotScore">Hot Score</option>
              <option value="sold">Sold</option>
              <option value="visits">Visits</option>
              <option value="conversionRate">Conversion Rate</option>
            </select>
            <button class="btnSecondary btnSmall" type="button" id="exportCsv">CSV</button>
            <button class="btnSecondary btnSmall" type="button" id="exportJson">JSON</button>
          </div>
          <div class="tableWrap">
            <table>
              <thead>
                <tr>
                  <th>الصورة</th><th class="sortable" data-saved-sort="name">المنتج</th><th class="sortable" data-saved-sort="product_created_at">التاريخ</th><th class="sortable" data-saved-sort="price">السعر</th><th class="sortable" data-saved-sort="qty">Qty</th><th class="sortable sorted-desc" data-saved-sort="sold">Sold</th><th class="sortable" data-saved-sort="visits">Visits</th><th class="sortable" data-saved-sort="conversion_rate">CR</th><th class="sortable" data-saved-sort="cpa">CPA</th><th class="sortable" data-saved-sort="hot_score">Hot</th><th class="sortable" data-saved-sort="sku">SKU</th><th>الرابط</th><th>حذف</th>
                </tr>
              </thead>
              <tbody id="rows"></tbody>
            </table>
          </div>
        </section>

        <!-- ===== STORES VIEW ===== -->
        <section class="view" data-view="stores">
          <div class="sectionTitle">
            <h2>المتاجر المتابعة</h2>
            <span>احفظ روابط المتاجر التي تريد الرجوع إليها وفحصها لاحقًا</span>
          </div>
          <div class="settingsWrap" style="margin-bottom:20px">
            <div class="settingsCard" style="padding:20px">
              <div style="display:flex;gap:12px;align-items:end">
                <div class="settingsField" style="flex:1;margin-bottom:0">
                  <label for="storeUrlInput">رابط المتجر</label>
                  <input id="storeUrlInput" type="url" placeholder="https://example.foorweb.store">
                </div>
                <button class="btnPrimary" type="button" id="saveStoreBtn" style="flex-shrink:0">حفظ متجر</button>
              </div>
              <p style="margin-top:12px;color:var(--muted);font-size:13px">حفظ المتجر يفعّل مراقبة يومية آمنة لمنتجاته العامة. لا يظهر المنتج في المنتجات الرابحة إلا عند اختيار حفظه كرابح.</p>
              <div class="settingsStatus" id="storesStatus"></div>
            </div>
          </div>
          <div class="tableWrap">
            <table>
              <thead>
                <tr>
                  <th>المتجر</th><th>تاريخ الإضافة</th><th>آخر فحص</th><th>الرابحة</th><th>المتابعة</th><th>فحص</th><th>حذف</th>
                </tr>
              </thead>
              <tbody id="storeRows"></tbody>
            </table>
          </div>
        </section>

        <!-- ===== SETTINGS VIEW ===== -->
        <section class="view" data-view="settings">
          <div class="sectionTitle">
            <h2>الإعدادات</h2>
            <span>إدارة القيم التي تؤثر على الحسابات المعروضة</span>
          </div>
          <div class="settingsWrap">
            <div class="settingsCard">
              <h3>إعدادات حساب التكاليف</h3>
              <p>تستخدم لحساب تكلفة الاكتساب (CPA) في الفحص والمنتجات المحفوظة. يتم ضرب هذه القيمة في عدد الزيارات لتقدير تكلفة الإعلانات.</p>
              <div class="settingsField">
                <label for="adCostInput">تكلفة الزيارة الإعلانية EUR</label>
                <input id="adCostInput" type="number" min="0" step="0.001" value="0.04">
              </div>
              <button class="btnPrimary" type="button" id="saveSettingsBtn">حفظ الإعدادات</button>
              <div class="settingsStatus" id="settingsStatus"></div>
            </div>
          </div>
        </section>
      </div>
    </main>

  </div>

  <script>
    const state = {
      products: [],
      dailyProducts: [],
      stores: [],
      previewProducts: [],
      previewUrl: "",
      previewMeta: { totalProducts: 0, soldProducts: 0 },
      search: "",
      sort: "hotScore",
      dailySearch: "",
      dailySort: "dailySold",
      previewSort: { key: "sold", direction: "desc" },
      savedSort: { key: "sold", direction: "desc" },
      adCostPerVisitEuro: 0.04
    };
    const qs = new URLSearchParams(location.search);
    const productPath = location.pathname.startsWith("/products/") ? decodeURIComponent(location.pathname.replace("/products/", "")) : "";

    const fmt = (n, digits = 0) => Number(n || 0).toLocaleString("fr-DZ", { maximumFractionDigits: digits });
    const pct = n => ((Number(n || 0) * 100).toFixed(2) + "%");
    const money = n => n == null ? "-" : Number(n).toFixed(2);
    const dateText = value => value ? new Date(value).toLocaleDateString("fr-DZ") : "-";
    const adCost = visits => Number(visits || 0) * state.adCostPerVisitEuro;
    const cpa = (visits, sold) => Number(sold || 0) > 0 ? adCost(visits) / Number(sold) : null;
    const notice = text => document.getElementById("notice").textContent = text;
    const settingsStatus = text => document.getElementById("settingsStatus").textContent = text;
    const viewTitles = {
      dashboard: ["لوحة التحكم", "منصة تحليل المنتجات والمنافسين لمتاجر Foorweb"],
      scan: ["الفحص الشامل", "افحص متجرًا عامًا واعرض المنتجات المباعة فقط بدون حفظ"],
      stores: ["المتاجر المتابعة", "احفظ المتاجر العامة التي تريد مراقبتها"],
      "daily-watch": ["المراقبة اليومية", "اكتشف أكثر المنتجات التي تتحرك يوميًا داخل المتاجر"],
      winners: ["المنتجات الرابحة", "المنتجات التي اخترت حفظها في قاعدة البيانات"],
      "winning-products": ["المنتجات المميزة", "المنتجات الأكثر تميزًا وتحقيقًا للأرباح"],
      reports: ["التقارير", "تقارير وإحصائيات شاملة عن أداء المتاجر"],
      alerts: ["التنبيهات", "إشعارات وتنبيهات حول تغييرات المنتجات"],
      settings: ["الإعدادات", "إدارة القيم التي تؤثر على الحسابات المعروضة"]
    };

    document.querySelectorAll("[data-view-link]").forEach(link => {
      link.addEventListener("click", event => {
        event.preventDefault();
        showView(link.getAttribute("data-view-link") || "scan");
      });
    });
    document.querySelectorAll("[data-view-button]").forEach(button => {
      button.addEventListener("click", () => showView(button.getAttribute("data-view-button") || "scan"));
    });
    document.querySelectorAll("[data-preview-sort]").forEach(header => {
      header.addEventListener("click", () => {
        setSort("preview", header.getAttribute("data-preview-sort") || "sold");
        renderPreview(state.previewMeta);
      });
    });
    document.querySelectorAll("[data-saved-sort]").forEach(header => {
      header.addEventListener("click", () => {
        setSort("saved", header.getAttribute("data-saved-sort") || "sold");
        renderRows();
      });
    });

    function showView(name) {
      const viewName = viewTitles[name] ? name : "dashboard";
      document.querySelectorAll("[data-view]").forEach(section => {
        section.classList.toggle("active", section.getAttribute("data-view") === viewName);
      });
      document.querySelectorAll("[data-view-link]").forEach(link => {
        link.classList.toggle("active", link.getAttribute("data-view-link") === viewName);
      });
      const title = document.getElementById("viewTitle");
      const subtitle = document.getElementById("viewSubtitle");
      if (title) title.textContent = viewTitles[viewName][0];
      if (subtitle) subtitle.textContent = viewTitles[viewName][1];
      history.replaceState(null, "", viewName === "dashboard" ? "/" : "/" + viewName);
    }

    function setSort(table, key) {
      const target = table === "preview" ? state.previewSort : state.savedSort;
      if (target.key === key) {
        target.direction = target.direction === "asc" ? "desc" : "asc";
      } else {
        target.key = key;
        target.direction = "desc";
      }
      updateSortHeaders(table);
    }

    function updateSortHeaders(table) {
      const selector = table === "preview" ? "[data-preview-sort]" : "[data-saved-sort]";
      const stateKey = table === "preview" ? state.previewSort : state.savedSort;
      document.querySelectorAll(selector).forEach(header => {
        const active = header.getAttribute(table === "preview" ? "data-preview-sort" : "data-saved-sort") === stateKey.key;
        header.classList.toggle("sorted-asc", active && stateKey.direction === "asc");
        header.classList.toggle("sorted-desc", active && stateKey.direction === "desc");
      });
    }

    function sortedRows(rows, sortState, valueGetter) {
      return rows.slice().sort((a, b) => {
        const av = valueGetter(a, sortState.key);
        const bv = valueGetter(b, sortState.key);
        const result = compareValues(av, bv);
        return sortState.direction === "asc" ? result : -result;
      });
    }

    function compareValues(a, b) {
      if (a == null && b == null) return 0;
      if (a == null) return -1;
      if (b == null) return 1;
      const an = typeof a === "number" ? a : Number(a);
      const bn = typeof b === "number" ? b : Number(b);
      if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
      const ad = Date.parse(String(a));
      const bd = Date.parse(String(b));
      if (Number.isFinite(ad) && Number.isFinite(bd)) return ad - bd;
      return String(a).localeCompare(String(b), "ar", { numeric: true, sensitivity: "base" });
    }

    function previewSortValue(product, key) {
      if (key === "cpa") return cpa(product.visits, product.sold);
      return product[key];
    }

    function savedSortValue(product, key) {
      if (key === "cpa") return cpa(product.visits, product.sold);
      return product[key];
    }

    document.getElementById("adCostInput").addEventListener("input", event => {
      const value = Number(event.target.value);
      if (!Number.isFinite(value) || value < 0) return;
      state.adCostPerVisitEuro = value;
      renderPreview(state.previewMeta);
      renderRows();
      if (productPath) renderDetail(productPath);
    });
    document.getElementById("saveSettingsBtn").addEventListener("click", saveSettings);
    document.getElementById("saveStoreBtn").addEventListener("click", saveStore);

    async function loadSettings() {
      settingsStatus("جاري تحميل الإعدادات...");
      const res = await fetch("/api/settings");
      const data = await res.json();
      if (!res.ok) {
        settingsStatus(data.error || "فشل تحميل الإعدادات");
        return;
      }
      state.adCostPerVisitEuro = Number(data.adCostPerVisitEuro);
      document.getElementById("adCostInput").value = String(state.adCostPerVisitEuro);
      settingsStatus("الإعدادات محملة من قاعدة البيانات");
      renderPreview(state.previewMeta);
      renderRows();
      if (productPath) renderDetail(productPath);
    }

    async function saveSettings() {
      const value = Number(document.getElementById("adCostInput").value);
      if (!Number.isFinite(value) || value < 0) {
        settingsStatus("تكلفة الزيارة يجب أن تكون رقمًا موجبًا أو صفر");
        return;
      }

      settingsStatus("جاري حفظ الإعدادات...");
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ adCostPerVisitEuro: value })
      });
      const data = await res.json();
      if (!res.ok) {
        settingsStatus(data.error || "فشل حفظ الإعدادات");
        return;
      }

      state.adCostPerVisitEuro = Number(data.adCostPerVisitEuro);
      document.getElementById("adCostInput").value = String(state.adCostPerVisitEuro);
      settingsStatus("تم حفظ الإعدادات في قاعدة البيانات");
      renderPreview(state.previewMeta);
      renderRows();
      if (productPath) renderDetail(productPath);
    }

    async function runStoreScan(url) {
      state.previewUrl = url;
      const dashboardInput = document.getElementById("urlInput");
      const scanInput = document.getElementById("scanUrlInput");
      if (dashboardInput) dashboardInput.value = url;
      if (scanInput) scanInput.value = url;
      notice("جاري فحص المتجر بطلب HTML واحد بدون حفظ...");
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 30000);
        const res = await fetch("/api/store-scan", {
          method:"POST",
          headers:{ "content-type":"application/json" },
          body:JSON.stringify({ url }),
          signal: controller.signal
        });
        clearTimeout(timer);
        const data = await res.json();
        if (!res.ok) { notice(data.error || "فشل scan"); return; }
        state.previewProducts = data.products || [];
        state.previewMeta = { totalProducts: data.totalProducts || 0, soldProducts: data.soldProducts || 0 };
        renderPreview(data);
        showView("scan");
        notice("تم العثور على " + data.soldProducts + " منتج مباع من أصل " + data.totalProducts + " منتج. لم يتم حفظ أي شيء.");
      } catch (error) {
        notice(error.name === "AbortError" ? "انتهت مهلة الفحص. الموقع لم يرد خلال 30 ثانية." : "فشل الفحص: " + error.message);
      }
    }

    document.getElementById("addForm").addEventListener("submit", event => {
      event.preventDefault();
      runStoreScan(document.getElementById("urlInput").value);
    });

    document.getElementById("scanForm").addEventListener("submit", event => {
      event.preventDefault();
      runStoreScan(document.getElementById("scanUrlInput").value);
    });

    // Mobile drawer toggle
    const sidebar = document.querySelector(".sidebar");
    const overlay = document.getElementById("sidebarOverlay");
    const menuBtn = document.getElementById("mobileMenuBtn");
    function toggleSidebar(open) {
      if (!sidebar || !overlay) return;
      sidebar.classList.toggle("open", open);
      overlay.classList.toggle("open", open);
      document.body.style.overflow = open ? "hidden" : "";
    }
    menuBtn?.addEventListener("click", () => toggleSidebar(true));
    overlay?.addEventListener("click", () => toggleSidebar(false));
    document.querySelectorAll("[data-view-link]").forEach(link => {
      link.addEventListener("click", () => { if (window.innerWidth <= 1100) toggleSidebar(false); });
    });

    document.getElementById("refreshBtn").onclick = loadProducts;
    document.getElementById("updateAllStoresBtn")?.addEventListener("click", async () => {
      await refreshDailyWatch();
    });
    document.getElementById("chartRange")?.addEventListener("change", renderChart);
    document.getElementById("searchInput").oninput = event => { state.search = event.target.value; loadProducts(); };
    document.getElementById("sortSelect").onchange = event => {
      state.sort = event.target.value;
      state.savedSort.key = savedSortKeyFromSelect(state.sort);
      state.savedSort.direction = "desc";
      updateSortHeaders("saved");
      loadProducts();
    };
    document.getElementById("exportCsv").onclick = () => location.href = exportUrl("/api/products/export.csv");
    document.getElementById("exportJson").onclick = () => location.href = exportUrl("/api/products/export.json");
    document.getElementById("dailySearchInput").oninput = event => { state.dailySearch = event.target.value; loadDailyWatch(); };
    document.getElementById("dailySortSelect").onchange = event => { state.dailySort = event.target.value; loadDailyWatch(); };
    document.getElementById("refreshDailyWatchBtn").addEventListener("click", refreshDailyWatch);

    async function loadStores() {
      const res = await fetch("/api/stores");
      const data = await res.json();
      if (!res.ok) {
        document.getElementById("storesStatus").textContent = data.error || "فشل تحميل المتاجر";
        return;
      }
      state.stores = data;
      renderStores();
      renderActiveStores();
    }

    async function saveStore() {
      const input = document.getElementById("storeUrlInput");
      const url = input.value.trim();
      if (!url) {
        document.getElementById("storesStatus").textContent = "أدخل رابط متجر أولًا";
        return;
      }
      document.getElementById("storesStatus").textContent = "جاري حفظ المتجر...";
      const res = await fetch("/api/stores", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url })
      });
      const data = await res.json();
      if (!res.ok) {
        document.getElementById("storesStatus").textContent = data.error || "فشل حفظ المتجر";
        return;
      }
      input.value = "";
      showView("stores");
      document.getElementById("storesStatus").textContent = "تم حفظ المتجر: " + (data.hostname || "");
      await loadStores();
    }

    function truncateUrl(url) {
      try {
        const u = new URL(url);
        const path = u.pathname.length > 1 ? u.pathname : "";
        const full = u.hostname + path;
        return full.length > 45 ? full.substring(0, 42) + "..." : full;
      } catch { return url.length > 45 ? url.substring(0, 42) + "..." : url; }
    }

    function renderStores() {
      const body = document.getElementById("storeRows");
      body.innerHTML = "";
      if (!state.stores.length) {
        body.innerHTML = '<tr><td colspan="7" class="emptyState">لا توجد متاجر محفوظة بعد</td></tr>';
        return;
      }
      for (const store of state.stores) {
        const tr = document.createElement("tr");
        const initial = (store.hostname || "S").charAt(0).toUpperCase();
        const displayUrl = truncateUrl(store.url);
        const fullUrl = escAttr(store.url);
        tr.innerHTML =
          '<td class="storeCell">' +
            '<div class="storeCellTop">' +
              '<div class="storeFavicon">' + esc(initial) + '</div>' +
              '<div class="storeCellInfo">' +
                '<div class="storeCellName">' + esc(store.hostname) + '</div>' +
                '<div class="storeCellUrlWrap">' +
                  '<a class="storeCellUrl" href="' + fullUrl + '" target="_blank" rel="noreferrer" title="' + fullUrl + '">' + esc(displayUrl) + '</a>' +
                  '<button class="storeCopyBtn" data-copy="' + fullUrl + '" title="نسخ الرابط" aria-label="نسخ الرابط">' +
                    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
                  '</button>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</td>' +
          '<td class="storeDate">' + dateText(store.created_at) + '</td>' +
          '<td class="storeDate">' + dateText(store.last_scan_at) + '</td>' +
          '<td class="storeCount">' + fmt(store.saved_products) + '</td>' +
          '<td class="storeCount">' + fmt(store.tracked_products) + '</td>' +
          '<td class="storeAction"><button class="btnSmall btnSecondary" type="button" data-scan-store="' + fullUrl + '" data-store-id="' + escAttr(store.id) + '">فحص</button></td>' +
          '<td class="storeAction"><button class="btnDanger" type="button" title="حذف المتجر" aria-label="حذف المتجر" data-delete-store="' + escAttr(store.id) + '">×</button></td>';
        body.appendChild(tr);
      }
    }

    async function copyToClipboard(text, btn) {
      try {
        await navigator.clipboard.writeText(text);
        const original = btn.innerHTML;
        btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
        btn.style.color = "#16a34a";
        setTimeout(() => { btn.innerHTML = original; btn.style.color = ""; }, 1500);
      } catch {}
    }

    document.getElementById("storeRows").addEventListener("click", async event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const copyBtn = target.closest("[data-copy]");
      if (copyBtn instanceof HTMLButtonElement) {
        const url = copyBtn.getAttribute("data-copy") || "";
        if (url) copyToClipboard(url, copyBtn);
        return;
      }
      const scanButton = target.closest("[data-scan-store]");
      if (scanButton instanceof HTMLButtonElement) {
        const storeId = scanButton.getAttribute("data-store-id") || "";
        if (!storeId) return;
        scanButton.disabled = true;
        notice("جاري تحديث مراقبة هذا المتجر وحفظ snapshot يومي...");
        const res = await fetch("/api/stores/" + encodeURIComponent(storeId) + "/scan", { method: "POST" });
        const data = await res.json();
        scanButton.disabled = false;
        if (!res.ok) { notice(data.error || "فشل فحص المتجر"); return; }
        notice("تم فحص المتجر وحفظ " + fmt(data.products) + " snapshot للمنتجات العامة.");
        await loadStores();
        await loadDailyWatch();
        showView("daily-watch");
        return;
      }

      const deleteButton = target.closest("[data-delete-store]");
      if (!(deleteButton instanceof HTMLButtonElement)) return;
      const storeId = deleteButton.getAttribute("data-delete-store");
      const store = state.stores.find(item => item.id === storeId);
      if (!storeId || !confirm("حذف المتجر " + (store?.hostname || "") + " وكل منتجاته المحفوظة؟")) return;

      deleteButton.disabled = true;
      const res = await fetch("/api/stores/" + encodeURIComponent(storeId), { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        deleteButton.disabled = false;
        document.getElementById("storesStatus").textContent = data.error || "فشل حذف المتجر";
        return;
      }
      document.getElementById("storesStatus").textContent = "تم حذف المتجر";
      await loadStores();
      await loadProducts();
    });

    function exportUrl(path) {
      const params = new URLSearchParams({ search: state.search, sort: state.sort });
      return path + "?" + params.toString();
    }

    function savedSortKeyFromSelect(value) {
      return {
        sold: "sold",
        visits: "visits",
        conversionRate: "conversion_rate",
        hotScore: "hot_score"
      }[value] || "hot_score";
    }

    async function loadProducts() {
      const params = new URLSearchParams({ search: state.search, sort: state.sort });
      const res = await fetch("/api/products?" + params.toString());
      const data = await res.json();
      state.products = data;
      renderStats();
      renderRows();
      if (productPath) renderDetail(productPath);
    }

    async function loadDailyWatch() {
      const params = new URLSearchParams({ search: state.dailySearch, sort: state.dailySort });
      const res = await fetch("/api/daily-watch?" + params.toString());
      const data = await res.json();
      if (!res.ok) {
        notice(data.error || "فشل تحميل المراقبة اليومية");
        return;
      }
      state.dailyProducts = data;
      renderDailyWatch();
    }

    async function refreshDailyWatch() {
      notice("جاري تحديث مراقبة المتاجر المحفوظة. سيتم استخدام طلب واحد لكل متجر...");
      const res = await fetch("/api/daily-watch/refresh", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        notice(data.error || "فشل تحديث مراقبة المتاجر");
        return;
      }
      notice("تم تحديث " + fmt(data.stores) + " متجر وحفظ " + fmt(data.products) + " snapshot للمنتجات.");
      await loadStores();
      await loadDailyWatch();
      showView("daily-watch");
    }

    function renderDailyWatch() {
      const rows = state.dailyProducts || [];
      const totalSold = rows.reduce((sum, p) => sum + Number(p.daily_sold || 0), 0);
      const totalVisits = rows.reduce((sum, p) => sum + Number(p.daily_visits || 0), 0);
      const best = rows[0];
      document.getElementById("dailyCount").textContent = fmt(rows.length);
      document.getElementById("dailySoldSum").textContent = fmt(totalSold);
      document.getElementById("dailyVisitsSum").textContent = fmt(totalVisits);
      document.getElementById("dailyBest").textContent = best ? best.name.slice(0, 22) : "-";

      const body = document.getElementById("dailyRows");
      body.innerHTML = "";
      if (!rows.length) {
        body.innerHTML = '<tr><td colspan="11" class="emptyState">لا توجد حركة يومية بعد. تحتاج على الأقل فحصين لنفس المتجر حتى يظهر الفرق اليومي.</td></tr>';
        return;
      }
      for (const p of rows) {
        const tr = document.createElement("tr");
        tr.innerHTML =
          '<td>' + (p.image ? '<img class="thumb" src="' + escAttr(p.image) + '" loading="lazy">' : "-") + '</td>' +
          '<td class="name"><a href="' + escAttr(p.url || "#") + '" target="_blank" rel="noreferrer">' + esc(p.name) + '</a><small>' + esc(p.sku || p.external_id || "") + '</small></td>' +
          '<td>' + esc(p.hostname || "-") + '</td>' +
          '<td><strong>' + fmt(p.daily_sold) + '</strong></td>' +
          '<td>' + fmt(p.daily_visits) + '</td>' +
          '<td>' + pct(p.daily_conversion_rate) + '</td>' +
          '<td>' + money(p.daily_cpa_euro) + '</td>' +
          '<td>' + fmt(p.sold) + '</td>' +
          '<td><span class="scoreBadge">' + fmt(p.hot_score) + '</span></td>' +
          '<td>' + dateText(p.scanned_at) + '</td>' +
          '<td><button class="btnPrimary btnSmall" type="button" data-mark-winner="' + escAttr(p.product_id) + '">حفظ كرابح</button></td>';
        body.appendChild(tr);
      }
    }

    function renderStats() {
      const totalSold = state.products.reduce((sum, p) => sum + Number(p.sold || 0), 0);
      const totalVisits = state.products.reduce((sum, p) => sum + Number(p.visits || 0), 0);
      const totalRevenue = state.products.reduce((sum, p) => sum + Number(p.estimated_revenue_dzd || 0), 0);
      const productsWithVisits = state.products.filter(p => Number(p.visits || 0) > 0);
      const avgCR = productsWithVisits.length > 0
        ? productsWithVisits.reduce((sum, p) => sum + (Number(p.sold || 0) / Number(p.visits || 0)), 0) / productsWithVisits.length
        : 0;
      const productsWithSales = state.products.filter(p => Number(p.sold || 0) > 0);
      const avgCPA = productsWithSales.length > 0
        ? productsWithSales.reduce((sum, p) => sum + (Number(p.estimated_ad_cost_euro || 0) / Number(p.sold || 0)), 0) / productsWithSales.length
        : null;
      const best = state.products.slice().sort((a, b) => Number(b.hot_score || 0) - Number(a.hot_score || 0))[0];
      document.getElementById("statProducts").textContent = fmt(state.products.length);
      document.getElementById("statSold").textContent = fmt(totalSold);
      document.getElementById("statVisits").textContent = fmt(totalVisits);
      document.getElementById("statBest").textContent = best ? best.name.slice(0, 22) : "-";
      document.getElementById("sideProducts").textContent = fmt(state.products.length);
      document.getElementById("sideActiveStores").textContent = fmt(state.stores.length);
      renderDashboardKpis(totalRevenue, totalVisits, avgCR, avgCPA);
      renderTopProducts();
      renderChart();
    }

    function renderDashboardKpis(totalRevenue, totalVisits, avgCR, avgCPA) {
      const salesEl = document.getElementById("kpiSales");
      const visitsEl = document.getElementById("kpiVisits");
      const crEl = document.getElementById("kpiCR");
      const cpaEl = document.getElementById("kpiCPA");
      const salesTrend = document.getElementById("kpiSalesTrend");
      const visitsTrend = document.getElementById("kpiVisitsTrend");
      const crTrend = document.getElementById("kpiCRTrend");
      const cpaTrend = document.getElementById("kpiCPATrend");
      if (salesEl) salesEl.textContent = fmt(totalRevenue) + " دج";
      if (visitsEl) visitsEl.textContent = fmt(totalVisits);
      if (crEl) crEl.textContent = (avgCR * 100).toFixed(2) + "%";
      if (cpaEl) cpaEl.textContent = avgCPA != null ? avgCPA.toFixed(2) + " €" : "-";
      if (salesTrend) salesTrend.textContent = "منتجات محفوظة: " + fmt(state.products.length);
      if (visitsTrend) visitsTrend.textContent = "إجمالي الزيارات المقدرة";
      if (crTrend) crTrend.textContent = "معدل التحويل الإجمالي";
      if (cpaTrend) cpaTrend.textContent = "متوسط تكلفة الاكتساب";
    }

    function renderTopProducts() {
      const body = document.getElementById("topProductsBody");
      if (!body) return;
      const top = state.products.slice().sort((a, b) => Number(b.hot_score || 0) - Number(a.hot_score || 0)).slice(0, 10);
      body.innerHTML = "";
      if (!top.length) {
        body.innerHTML = '<tr><td colspan="7" class="emptyState">لا توجد منتجات محفوظة بعد</td></tr>';
        return;
      }
      top.forEach((p, i) => {
        const rank = i + 1;
        const rankClass = rank === 1 ? "gold" : rank === 2 ? "silver" : rank === 3 ? "bronze" : "default";
        const tr = document.createElement("tr");
        const pa = cpa(p.visits, p.sold);
        tr.innerHTML =
          '<td><span class="rankBadge ' + rankClass + '">' + rank + '</span></td>' +
          '<td><div class="prodInfo">' +
            (p.image ? '<img class="prodThumb" src="' + escAttr(p.image) + '" loading="lazy">' : '<div class="prodThumb" style="display:grid;place-items:center;color:var(--muted);font-size:10px">—</div>') +
            '<div class="prodName">' + esc(p.name) + '<span>' + esc(p.external_id || "") + '</span></div>' +
          '</div></td>' +
          '<td>' + fmt(p.sold) + '</td>' +
          '<td>' + fmt(p.visits) + '</td>' +
          '<td>' + (p.conversion_rate != null ? (Number(p.conversion_rate) * 100).toFixed(1) + "%" : "-") + '</td>' +
          '<td>' + (pa != null ? pa.toFixed(2) + "€" : "-") + '</td>' +
          '<td><span class="hotScoreBadge">' + fmt(p.hot_score) + '</span></td>';
        body.appendChild(tr);
      });
    }

    function renderChart() {
      const svg = document.getElementById("chartSvg");
      if (!svg) return;
      const range = parseInt(document.getElementById("chartRange")?.value || "7", 10);
      const days = [];
      for (let i = range - 1; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = d.toISOString().slice(0, 10);
        days.push({ key, label: d.toLocaleDateString("fr-DZ", { day: "numeric", month: "short" }), value: 0 });
      }
      const now = Date.now();
      for (const p of state.products) {
        const dateStr = p.last_seen_at || p.scanned_at || p.product_created_at;
        if (!dateStr) continue;
        const diffDays = Math.floor((now - new Date(dateStr).getTime()) / 86400000);
        if (diffDays >= 0 && diffDays < range) {
          const idx = range - 1 - diffDays;
          if (idx >= 0 && idx < days.length) {
            days[idx].value += Number(p.estimated_revenue_dzd || 0);
          }
        }
      }
      const maxVal = Math.max(...days.map(d => d.value), 1);
      const width = 600;
      const height = 200;
      const pad = { top: 20, right: 10, bottom: 30, left: 10 };
      const chartW = width - pad.left - pad.right;
      const chartH = height - pad.top - pad.bottom;
      const barW = Math.max(8, chartW / days.length - 6);
      let bars = "";
      let labels = "";
      days.forEach((d, i) => {
        const x = pad.left + i * (chartW / days.length) + (chartW / days.length - barW) / 2;
        const barH = (d.value / maxVal) * chartH;
        const y = pad.top + chartH - barH;
        bars += '<rect x="' + x + '" y="' + y + '" width="' + barW + '" height="' + barH + '" rx="3" fill="#3f775f" opacity="0.8"><title>' + d.key + ": " + fmt(d.value) + " دج" + '</title></rect>';
        labels += '<text x="' + (x + barW / 2) + '" y="' + (height - 6) + '" text-anchor="middle" fill="#9ca3af" font-size="9" font-family="Tajawal, sans-serif">' + d.label + '</text>';
      });
      const yTicks = [0, Math.round(maxVal / 2), Math.round(maxVal)];
      const yLabels = yTicks.map(v =>
        '<text x="' + (pad.left - 6) + '" y="' + (pad.top + chartH - (v / maxVal) * chartH + 4) + '" text-anchor="end" fill="#d1d5db" font-size="9" font-family="Tajawal, sans-serif">' + fmt(v) + '</text>'
      ).join("");
      svg.innerHTML = '<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="#fafafa" rx="8"/>' +
        '<g transform="translate(0,0)">' + yLabels + bars + labels + '</g>';
    }

    function renderActiveStores() {
      const grid = document.getElementById("activeStoreGrid");
      if (!grid) return;
      grid.innerHTML = "";
      if (!state.stores.length) {
        grid.innerHTML = '<div style="grid-column:1/-1;color:var(--muted);text-align:center;padding:24px">لا توجد متاجر نشطة. أضف متجرًا جديدًا لبدء المراقبة.</div>';
        return;
      }
      const lastScan = state.stores.reduce((latest, s) => {
        if (s.last_scan_at && (!latest || s.last_scan_at > latest)) return s.last_scan_at;
        return latest;
      }, null);
      if (lastScan) document.getElementById("sideLastScan").textContent = dateText(lastScan);
      for (const store of state.stores.slice(0, 6)) {
        const card = document.createElement("div");
        card.className = "storeCard";
        const isOnline = store.last_scan_at && (Date.now() - new Date(store.last_scan_at).getTime() < 86400000 * 3);
        card.innerHTML =
          '<div class="storeTop">' +
            '<div class="storeLogo">' + esc(store.hostname.charAt(0).toUpperCase()) + '</div>' +
            '<div class="storeInfo">' +
              '<div class="storeName" title="' + escAttr(store.url) + '">' + esc(store.hostname) + '</div>' +
              '<span class="storeStatus ' + (isOnline ? "online" : "offline") + '"><span class="storeStatusDot"></span>' + (isOnline ? "نشط" : "غير نشط") + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="storeStats">' +
            '<div class="storeStat"><span>المنتجات</span><strong>' + fmt(store.saved_products) + '</strong></div>' +
            '<div class="storeStat"><span>آخر فحص</span><strong>' + dateText(store.last_scan_at) + '</strong></div>' +
          '</div>' +
          '<div class="storeActions">' +
            '<button class="btnSecondary btnSmall" type="button" data-scan-store="' + escAttr(store.url) + '" data-store-id="' + escAttr(store.id) + '">فحص</button>' +
            '<button class="btnDanger btnSmall" type="button" data-delete-store="' + escAttr(store.id) + '" title="حذف">حذف</button>' +
          '</div>';
        grid.appendChild(card);
      }
    }

    function renderPreview(scan) {
      updateSortHeaders("preview");
      const products = sortedRows(state.previewProducts, state.previewSort, previewSortValue);
      const totalSold = products.reduce((sum, p) => sum + Number(p.sold || 0), 0);
      document.getElementById("scanTotal").textContent = fmt(scan.totalProducts || 0);
      document.getElementById("scanSold").textContent = fmt(products.length);
      document.getElementById("scanSoldSum").textContent = fmt(totalSold);
      document.getElementById("scanBest").textContent = products[0] ? products[0].name.slice(0, 22) : "-";

      const body = document.getElementById("previewRows");
      body.innerHTML = "";
      if (!products.length) {
        body.innerHTML = '<tr><td colspan="13" class="emptyState">لا توجد منتجات مباعة في آخر فحص. جرّب رابط متجر يحتوي على منتجات مباعة أو افحص رابطًا آخر.</td></tr>';
        return;
      }
      for (const p of products) {
        const tr = document.createElement("tr");
        tr.innerHTML =
          '<td class="col-image">' + (p.image ? '<img class="thumb" src="' + escAttr(p.image) + '" loading="lazy">' : "-") + "</td>" +
          '<td class="col-name name">' + esc(p.name) + '<small>' + esc(p.id || "") + "</small></td>" +
          '<td class="col-date">' + dateText(p.timestamp) + "</td>" +
          '<td class="col-price">' + fmt(p.price) + " دج</td>" +
          '<td class="col-qty ' + (Number(p.qty) < 0 ? "danger" : "") + '">' + fmt(p.qty) + "</td>" +
          '<td class="col-sold">' + fmt(p.sold) + "</td>" +
          '<td class="col-visits">' + fmt(p.visits) + "</td>" +
          '<td class="col-cr">' + pct(p.conversionRate) + "</td>" +
          '<td class="col-cpa">' + money(cpa(p.visits, p.sold)) + "</td>" +
          '<td class="col-hot"><span class="score">' + fmt(p.hotScore) + "</span></td>" +
          '<td class="col-sku">' + esc(p.sku || "-") + "</td>" +
          '<td class="col-link">' + (p.url ? '<a href="' + escAttr(p.url) + '" target="_blank" rel="noreferrer">فتح</a>' : "-") + "</td>" +
          '<td class="col-action"><button class="btnPrimary btnSmall" type="button" data-save-preview="' + escAttr(p.id) + '">حفظ</button></td>';
        body.appendChild(tr);
      }
    }

    function renderRows() {
      updateSortHeaders("saved");
      const body = document.getElementById("rows");
      body.innerHTML = "";
      for (const p of sortedRows(state.products, state.savedSort, savedSortValue)) {
        const tr = document.createElement("tr");
        tr.innerHTML =
          '<td class="col-image">' + (p.image ? '<img class="thumb" src="' + escAttr(p.image) + '" loading="lazy">' : "-") + "</td>" +
          '<td class="col-name name"><a href="/products/' + encodeURIComponent(p.product_id) + '">' + esc(p.name) + '</a><small>' + esc(p.external_id || "") + "</small></td>" +
          '<td class="col-date">' + dateText(p.product_created_at) + "</td>" +
          '<td class="col-price">' + fmt(p.price) + " دج</td>" +
          '<td class="col-qty ' + (Number(p.qty) < 0 ? "danger" : "") + '">' + fmt(p.qty) + "</td>" +
          '<td class="col-sold">' + fmt(p.sold) + "</td>" +
          '<td class="col-visits">' + fmt(p.visits) + "</td>" +
          '<td class="col-cr">' + pct(p.conversion_rate) + "</td>" +
          '<td class="col-cpa">' + money(cpa(p.visits, p.sold)) + "</td>" +
          '<td class="col-hot"><span class="score">' + fmt(p.hot_score) + "</span></td>" +
          '<td class="col-sku">' + esc(p.sku || "-") + "</td>" +
          '<td class="col-link">' + (p.url ? '<a href="' + escAttr(p.url) + '" target="_blank" rel="noreferrer">فتح</a>' : "-") + "</td>" +
          '<td class="col-action"><button class="dangerBtn iconBtn" type="button" title="حذف المنتج" aria-label="حذف المنتج" data-delete-product="' + escAttr(p.product_id) + '">×</button></td>';
        body.appendChild(tr);
      }
    }

    document.getElementById("rows").addEventListener("click", async event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest("[data-delete-product]");
      if (!(button instanceof HTMLButtonElement)) return;
      const productId = button.getAttribute("data-delete-product");
      const product = state.products.find(item => item.product_id === productId);
      if (!productId || !confirm("حذف المنتج " + (product?.name || "") + " وكل snapshots الخاصة به؟")) return;

      button.disabled = true;
      notice("جاري حذف المنتج...");
      const res = await fetch("/api/products/" + encodeURIComponent(productId), { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) {
        button.disabled = false;
        notice(data.error || "فشل الحذف");
        return;
      }

      notice("تم حذف المنتج");
      if (productPath === productId) {
        location.href = "/";
        return;
      }
      await loadProducts();
      await loadStores();
    });

    document.getElementById("previewRows").addEventListener("click", async event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest("[data-save-preview]");
      if (!(button instanceof HTMLButtonElement)) return;
      const previewId = button.getAttribute("data-save-preview");
      const product = state.previewProducts.find(item => item.id === previewId);
      if (!product || !state.previewUrl) return;

      button.disabled = true;
      notice("جاري حفظ المنتج في قسم المنتجات الرابحة...");
      const res = await fetch("/api/profitable-products", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: state.previewUrl, product })
      });
      const data = await res.json();
      if (!res.ok) {
        button.disabled = false;
        notice(data.error || "فشل حفظ المنتج");
        return;
      }
      button.textContent = "محفوظ";
      notice("تم حفظ المنتج كرابح");
      await loadProducts();
      await loadStores();
    });

    document.getElementById("dailyRows").addEventListener("click", async event => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const button = target.closest("[data-mark-winner]");
      if (!(button instanceof HTMLButtonElement)) return;
      const productId = button.getAttribute("data-mark-winner");
      if (!productId) return;

      button.disabled = true;
      notice("جاري حفظ المنتج كرابح...");
      const res = await fetch("/api/products/" + encodeURIComponent(productId) + "/winner", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        button.disabled = false;
        notice(data.error || "فشل حفظ المنتج كرابح");
        return;
      }
      button.textContent = "محفوظ";
      notice("تم حفظ المنتج في المنتجات الرابحة");
      await loadProducts();
      await loadStores();
      await loadDailyWatch();
    });

    async function renderDetail(productId) {
      const res = await fetch("/api/products/" + encodeURIComponent(productId));
      const data = await res.json();
      if (!res.ok) return;
      const latest = data.latest || {};
      const d = data.deltas || {};
      const p = data.product || {};
      const box = document.getElementById("detail");
      box.className = "detail open";
      box.innerHTML = '<a href="/">رجوع للDashboard</a><h2>' + esc(p.name || "Product") + '</h2>' +
        '<div class="detailGrid">' +
        metric("Delta Sold", fmt(d.sold)) +
        metric("Delta Visits", fmt(d.visits)) +
        metric("Estimated CPA", money(cpa(latest.visits, latest.sold))) +
        metric("Conversion Rate", pct(latest.conversion_rate)) +
        metric("Hot Score", fmt(latest.hot_score)) +
        metric("Revenue DZD", fmt(latest.estimated_revenue_dzd)) +
        '</div>';
    }

    function metric(label, value) { return '<div class="metric"><span>' + label + '</span><strong>' + value + '</strong></div>'; }
    function esc(value) { return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch])); }
    function escAttr(value) { return esc(value); }
    loadSettings().catch(error => settingsStatus(error.message));
    loadStores().catch(error => document.getElementById("storesStatus").textContent = error.message);
    loadProducts().catch(error => notice(error.message));
    loadDailyWatch().catch(error => notice(error.message));
    showView(location.pathname.replace("/", "") || "dashboard");
  </script>
</body>
</html>`;
}
