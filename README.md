# FoorSpy AI

FoorSpy AI is a Cloudflare Workers + D1 MVP for analyzing public product data from Foorweb-like storefronts.

It only fetches public HTML, looks for the Next.js `__NEXT_DATA__` script, extracts product objects from known `pageProps` paths, stores daily snapshots, and displays a dashboard.

## Features

- Add a public store/product URL.
- Run a temporary full-store scan with one HTML fetch.
- Show only sold products (`sold > 0`) sorted by highest sold count.
- Save only products you explicitly mark as profitable.
- Parse products from:
  - `pageProps.product`
  - `pageProps.products`
  - `pageProps.storeData.allProducts`
  - `pageProps.storeData.products`
  - `pageProps.storeData` when it is an array
- Store selected profitable products and their snapshots in Cloudflare D1.
- Dashboard with search, sorting, summary cards, CSV export, and JSON export.
- Product details page with latest vs previous deltas.
- Daily Cron Trigger for saved stores.

## Safety Model

- No login, scraping behind auth, brute force, bypass, or high-volume requests.
- A scan performs a single HTML request for the supplied URL.
- The Cron Trigger refreshes only products you already saved. It does not add new products automatically.
- The app stores product and product-metric data only, not customer personal data.

## Setup

Install dependencies:

```bash
npm install
```

Create a D1 database:

```bash
npx wrangler d1 create foorspy-ai
```

Copy the returned `database_id` into `wrangler.toml`.

Apply the schema locally:

```bash
npm run db:schema:local
```

Run locally:

```bash
npm run dev
```

Open the local Wrangler URL, usually:

```text
http://localhost:8787
```

## Deploy

Apply the schema to the remote D1 database:

```bash
npm run db:schema:remote
```

Deploy the Worker:

```bash
npm run deploy
```

The Cron Trigger is configured in `wrangler.toml`:

```toml
[triggers]
crons = ["17 2 * * *"]
```

This runs once daily at 02:17 UTC.

## API

### Add store

```http
POST /api/stores
Content-Type: application/json

{ "url": "https://example.foorweb.store" }
```

### Scan URL or saved store

`/api/scan` is kept as a no-save scan endpoint. It returns temporary results and does not write products to D1.

```http
POST /api/scan
Content-Type: application/json

{ "url": "https://example.foorweb.store/product/example" }
```

### Full store scan without saving

Fetches public HTML once, extracts products, hides products with zero sales, and sorts by highest sold count:

```http
POST /api/store-scan
Content-Type: application/json

{ "url": "https://example.foorweb.store" }
```

### Save profitable product

Saves only the selected product from a temporary scan:

```json
{
  "url": "https://example.foorweb.store",
  "product": {
    "id": "external-product-id",
    "name": "Product name",
    "price": 5900,
    "qty": -120,
    "sold": 120,
    "visits": 4000
  }
}
```

### List products

```http
GET /api/products?search=sku-or-name&sort=hotScore
```

Supported sort keys:

- `sold`
- `visits`
- `conversionRate`
- `hotScore`

### Product detail

```http
GET /api/products/:id
```

### Delete product

Deletes a product and all of its stored snapshots:

```http
DELETE /api/products/:id
```

### Delete store

Deletes a saved store, its products, and their snapshots:

```http
DELETE /api/stores/:id
```

### Export

```http
GET /api/products/export.csv
GET /api/products/export.json
```

## Files

- `src/index.ts`: Worker routes, D1 persistence, Cron, dashboard HTML.
- `src/parser.ts`: Next.js `__NEXT_DATA__` parser and product normalization.
- `src/scoring.ts`: product metrics and hot score calculation.
- `schema.sql`: D1 schema and indexes.
- `wrangler.toml`: Cloudflare Worker, D1 binding, and Cron config.
