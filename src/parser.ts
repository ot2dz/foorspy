export type RawProduct = Record<string, unknown>;

export type NormalizedProduct = {
  id: string;
  name: string;
  price: number;
  oldPrice: number | null;
  qty: number;
  sold: number | null;
  visits: number;
  directViews: number;
  facebookViews: number;
  instagramViews: number;
  sku: string | null;
  url: string | null;
  image: string | null;
  gallery: string[];
  timestamp: string | null;
  raw: RawProduct;
};

export function extractProductsFromHtml(html: string, sourceUrl: string): NormalizedProduct[] {
  const json = extractNextDataJson(html);
  const data = JSON.parse(json) as Record<string, unknown>;
  const pageProps = getObject(getObject(getObject(data, "props"), "pageProps"));
  const candidates = collectCandidateProducts(pageProps);
  const baseUrl = new URL(sourceUrl);

  return candidates
    .filter(isObject)
    .map((product, index) => normalizeProduct(product, baseUrl, index))
    .filter((product) => product.name !== "بدون اسم" || product.id !== "-");
}

export function extractNextDataJson(html: string): string {
  const match = html.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match?.[1]) {
    throw new Error("لم يتم العثور على سكريبت __NEXT_DATA__ في HTML");
  }
  return decodeHtmlEntities(match[1].trim());
}

function collectCandidateProducts(pageProps: Record<string, unknown>): unknown[] {
  const storeData = pageProps.storeData;
  const paths = [
    getArray(getObject(storeData), "allProducts"),
    getArray(getObject(storeData), "products"),
    getArray(pageProps, "allProducts"),
    pageProps.product ? [pageProps.product] : [],
    getArray(pageProps, "products"),
    Array.isArray(storeData) ? storeData : []
  ];

  const products: unknown[] = [];
  for (const list of paths) {
    for (const item of list) products.push(item);
  }

  const seen = new Set<string>();
  return products.filter((item, index) => {
    const key = isObject(item)
      ? String(item.id ?? item.sku ?? item.url ?? item.slug ?? item.name ?? index)
      : String(index);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function normalizeProduct(product: RawProduct, baseUrl: URL, index: number): NormalizedProduct {
  const gallery = stringArray(product.newGallery).length ? stringArray(product.newGallery) : stringArray(product.gallery);
  const rawUrl = firstString(product.url, product.slug, product.handle);
  const image = firstString(product.newImage, product.image, product.thumbnail, gallery[0]);
  const timestamp =
    inferProductCreatedAt(product) ??
    normalizeTimestamp(product.createdAt ?? product.created_at ?? product.created) ??
    normalizeTimestamp(product.timeStamp ?? product.timestamp ?? product.updatedAt);
  const id = firstString(product.id, product._id, product.productId, product.sku, rawUrl) ?? `product-${index + 1}`;

  return {
    id,
    name: firstString(product.name, product.title) ?? "بدون اسم",
    price: numberValue(product.price),
    oldPrice: optionalNumber(product.oldPrice ?? product.compareAtPrice ?? product.old_price),
    qty: numberValue(product.qty),
    sold: optionalNumber(product.sold),
    visits: numberValue(product.visits),
    directViews: numberValue(product.directViews),
    facebookViews: numberValue(product.facebookViews),
    instagramViews: numberValue(product.instagramViews),
    sku: firstString(product.sku, product.SKU),
    url: normalizeUrl(rawUrl, baseUrl),
    image: normalizeUrl(image, baseUrl),
    gallery: gallery.map((entry) => normalizeUrl(entry, baseUrl)).filter(Boolean) as string[],
    timestamp,
    raw: product
  };
}

function normalizeTimestamp(value: unknown): string | null {
  if (isObject(value) && typeof value._seconds === "number") {
    return new Date(value._seconds * 1000).toISOString();
  }
  if (typeof value === "number") {
    return new Date(value > 10_000_000_000 ? value : value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

export function inferProductCreatedAt(product: RawProduct): string | null {
  const candidates: string[] = [];
  collectStringValues(product.image, candidates);
  collectStringValues(product.newImage, candidates);
  collectStringValues(product.gallery, candidates);
  collectStringValues(product.newGallery, candidates);
  collectStringValues(product.galleryDz, candidates);
  collectStringValues(product.galleryServerDz, candidates);
  collectStringValues(product.textEditor, candidates);
  collectStringValues(product.newTextEditor, candidates);
  collectStringValues(product.textEditorMigrationDate, candidates);

  const dates = candidates
    .flatMap(extractDatesFromString)
    .filter((date) => Number.isFinite(date.getTime()))
    .sort((a, b) => a.getTime() - b.getTime());

  return dates[0]?.toISOString() ?? null;
}

function collectStringValues(value: unknown, target: string[]): void {
  if (typeof value === "string" && value.trim()) {
    target.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, target);
  }
}

function extractDatesFromString(value: string): Date[] {
  const dates: Date[] = [];
  for (const match of value.matchAll(/(?:^|[^\d])((?:16|17|18)\d{11})(?!\d)/g)) {
    const timestamp = Number(match[1]);
    if (Number.isFinite(timestamp)) dates.push(new Date(timestamp));
  }

  const isoMatch = value.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/);
  if (isoMatch) dates.push(new Date(isoMatch[0]));

  return dates;
}

function normalizeUrl(value: string | null | undefined, baseUrl: URL): string | null {
  if (!value) return null;
  try {
    return new URL(value, baseUrl.origin).toString();
  } catch {
    return value;
  }
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function numberValue(value: unknown): number {
  return optionalNumber(value) ?? 0;
}

function optionalNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[^\d,.-]/g, "").replace(",", ".");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function getObject(value: unknown, key?: string): Record<string, unknown> {
  const target = key && isObject(value) ? value[key] : value;
  return isObject(target) ? target : {};
}

function getArray(value: Record<string, unknown>, key: string): unknown[] {
  return Array.isArray(value[key]) ? value[key] : [];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
