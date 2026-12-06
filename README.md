# Multi-Tenant Retail REST API — Supermarket Chain

Stage 2 · API & Data Layer implementation for a neighbourhood supermarket chain where multiple branches share one database with strict tenant isolation.

## Key Guarantees & Features

1. **Strict Tenant Isolation (`branch_id`)**
   - Every tenant table carries `branch_id` and composite `UNIQUE (branch_id, id)`.
   - Child tables enforce same-branch referential integrity at the database level via composite foreign keys (`FOREIGN KEY (branch_id, category_id) REFERENCES categories(branch_id, id)`).
   - All repository SQL executes exclusively through [`TenantScopedDB`](src/db/tenantDb.js), which asserts every `SELECT`/`UPDATE`/`DELETE` contains `WHERE ... branch_id = @branch_id` and every `INSERT` explicitly writes `branch_id`, forcibly binding `branch_id` from the verified JWT.
   - Any mismatched `X-Branch-Id` header, `?branch_id=` query parameter, or `branch_id` body field is rejected with `403 TENANT_MISMATCH` and recorded in `audit_logs`.

2. **JWT Authentication & Role-Based Permissions (RBAC)**
   - HS256 JWT signed with HMAC-SHA256 (`node:crypto`) + `scrypt` per-user salted password hashing.
   - Roles: `branch_admin`, `inventory_manager`, `cashier`, `viewer`.

3. **REST API Quality**
   - Strict schema validation (`400 VALIDATION_ERROR` with per-field details).
   - Both **keyset cursor pagination** (`?cursor=...&limit=20`) and **offset pagination** (`?page=1&limit=20`).
   - Consistent JSON error envelope with `code`, `message`, `status`, `request_id`, `timestamp`, and `details`.
   - Atomic POS checkout with `Idempotency-Key` deduplication and `stock_qty >= qty` race-free updates.

4. **Documentation & 10x Capacity Engineering**
   - OpenAPI 3.1.0 spec served live at `GET /openapi.json` and exported to [`docs/openapi.json`](docs/openapi.json).
   - Interactive API explorer served at `GET /docs`.
   - Postman v2.1 collection at [`docs/postman_collection.json`](docs/postman_collection.json).
   - One-page capacity estimate in [`CAPACITY_ESTIMATE.md`](CAPACITY_ESTIMATE.md) + concurrency benchmark in [`scripts/benchmark.js`](scripts/benchmark.js).

## Quick Start

```bash
# 1. Run database migrations
npm.cmd run migrate

# 2. Seed sample branches (OAK-01 & RIV-02)
npm.cmd run seed

# 3. Start API server (http://127.0.0.1:3000)
npm.cmd start

# 4. Run full automated test suite (tenant isolation, RBAC, pagination, errors, POS)
npm.cmd test

# 5. Run 10x concurrency benchmark
npm.cmd run benchmark
```

## Endpoints Overview

- `GET /health` — Service health & applied migrations
- `GET /docs` — Interactive OpenAPI explorer UI
- `GET /openapi.json` — OpenAPI 3.1.0 JSON specification
- `POST /api/v1/auth/register-branch` — Onboard branch + `branch_admin`
- `POST /api/v1/auth/login` — Issue tenant-scoped JWT
- `GET /api/v1/auth/me` — Session profile & permissions
- `GET / POST /api/v1/users`, `PATCH /api/v1/users/:id` — Branch staff management
- `GET / POST /api/v1/categories`, `PATCH / DELETE /api/v1/categories/:id` — Categories
- `GET / POST /api/v1/products`, `GET / PATCH / DELETE /api/v1/products/:id` — Inventory catalog
- `GET / POST /api/v1/products/:id/stock-movements` — Stock ledger movements
- `GET / POST /api/v1/orders`, `GET /api/v1/orders/:id`, `POST /api/v1/orders/:id/refund` — POS orders & refunds
- `GET /api/v1/audit-logs` — Branch security & mutation audit trail
