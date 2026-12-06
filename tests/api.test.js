import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { assertTenantScopedSql, forTenant } from '../src/db/tenantDb.js';
import { signJwt } from '../src/security/crypto.js';

async function startTestApp(overrides = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retail-api-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath,
    jwtSecret: 'test-jwt-secret-key-2026',
    rateLimitPerMin: 10000,
    ...overrides,
  });

  async function req(method, route, { token, body, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    return app.inject({
      method,
      url: route,
      headers: reqHeaders,
      body,
    });
  }

  return {
    app,
    req,
    async cleanup() {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('TenantScopedDB structural guard rejects unscoped SQL queries', () => {
  assert.throws(() => assertTenantScopedSql('SELECT * FROM products'), /TENANT_ISOLATION_VIOLATION|missing mandatory/i);
  assert.throws(() => assertTenantScopedSql('UPDATE products SET price_cents = 100 WHERE id = @id'), /missing mandatory/i);
  assert.throws(() => assertTenantScopedSql('DELETE FROM products WHERE id = @id'), /missing mandatory/i);
  assert.throws(
    () => assertTenantScopedSql('INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (@id, @name, @slug, @c, @u)'),
    /missing branch_id/i
  );
  assert.doesNotThrow(() =>
    assertTenantScopedSql('SELECT * FROM products WHERE branch_id = @branch_id AND id = @id')
  );
});

test('SQLite composite foreign keys block cross-tenant linking at the DB engine level', async () => {
  const ctx = await startTestApp();
  try {
    const regA = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'BR-A',
        branch_name: 'Branch A',
        address: '100 A Street',
        admin_name: 'Admin A',
        admin_email: 'a@branch.test',
        admin_password: 'Password123!',
      },
    });
    const regB = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'BR-B',
        branch_name: 'Branch B',
        address: '200 B Street',
        admin_name: 'Admin B',
        admin_email: 'b@branch.test',
        admin_password: 'Password123!',
      },
    });

    const catA = await ctx.req('POST', '/api/v1/categories', {
      token: regA.body.access_token,
      body: { name: 'Dairy', slug: 'dairy' },
    });

    const tdbB = forTenant(ctx.app.db, regB.body.branch.id);
    assert.throws(() => {
      tdbB.run(
        `INSERT INTO products (
           branch_id, id, category_id, sku, name, unit, price_cents, cost_cents, stock_qty, reorder_level, is_active, version, created_at, updated_at
         ) VALUES (
           @branch_id, 'prd_bad', @category_id, 'SKU-BAD', 'Leak Milk', 'litre', 200, 100, 10, 5, 1, 1, '2026-12-06T00:00:00Z', '2026-12-06T00:00:00Z'
         )`,
        { category_id: catA.body.data.id }
      );
    }, /FOREIGN KEY constraint failed/i);
  } finally {
    await ctx.cleanup();
  }
});

test('End-to-end strict tenant isolation across two branches sharing one database', async () => {
  const ctx = await startTestApp();
  try {
    const branchA = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'OAK-01',
        branch_name: 'Oakwood Market',
        address: '12 Oakwood Ave',
        admin_name: 'Alice Admin',
        admin_email: 'alice@oak.test',
        admin_password: 'Password123!',
      },
    });
    assert.equal(branchA.status, 201);

    const branchB = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'RIV-02',
        branch_name: 'Riverside Market',
        address: '88 River Rd',
        admin_name: 'Bob Admin',
        admin_email: 'bob@riv.test',
        admin_password: 'Password123!',
      },
    });
    assert.equal(branchB.status, 201);

    const tokenA = branchA.body.access_token;
    const tokenB = branchB.body.access_token;

    // Branch A creates category, product, and order
    const catA = await ctx.req('POST', '/api/v1/categories', {
      token: tokenA,
      body: { name: 'Produce', slug: 'produce' },
    });
    assert.equal(catA.status, 201);

    const prodA = await ctx.req('POST', '/api/v1/products', {
      token: tokenA,
      body: {
        category_id: catA.body.data.id,
        sku: 'APPLE-01',
        name: 'Oakwood Apples',
        unit: 'kg',
        price_cents: 450,
        cost_cents: 250,
        stock_qty: 40,
      },
    });
    assert.equal(prodA.status, 201);

    const orderA = await ctx.req('POST', '/api/v1/orders', {
      token: tokenA,
      body: {
        payment_method: 'card',
        items: [{ product_id: prodA.body.data.id, quantity: 3 }],
      },
    });
    assert.equal(orderA.status, 201);

    // Branch B lists resources -> must see ZERO Branch A records
    const listCatsB = await ctx.req('GET', '/api/v1/categories', { token: tokenB });
    assert.equal(listCatsB.status, 200);
    assert.equal(listCatsB.body.data.length, 0);

    const listProdsB = await ctx.req('GET', '/api/v1/products', { token: tokenB });
    assert.equal(listProdsB.status, 200);
    assert.equal(listProdsB.body.data.length, 0);

    const listOrdersB = await ctx.req('GET', '/api/v1/orders', { token: tokenB });
    assert.equal(listOrdersB.status, 200);
    assert.equal(listOrdersB.body.data.length, 0);

    const listUsersB = await ctx.req('GET', '/api/v1/users', { token: tokenB });
    assert.equal(listUsersB.status, 200);
    assert.equal(listUsersB.body.data.length, 1);
    assert.equal(listUsersB.body.data[0].email, 'bob@riv.test');

    // Branch B attempts direct ID access & mutation on Branch A resources -> all 404 NOT_FOUND
    const getProdCross = await ctx.req('GET', `/api/v1/products/${prodA.body.data.id}`, { token: tokenB });
    assert.equal(getProdCross.status, 404);
    assert.equal(getProdCross.body.error.code, 'NOT_FOUND');

    const patchProdCross = await ctx.req('PATCH', `/api/v1/products/${prodA.body.data.id}`, {
      token: tokenB,
      body: { price_cents: 1 },
    });
    assert.equal(patchProdCross.status, 404);

    const delProdCross = await ctx.req('DELETE', `/api/v1/products/${prodA.body.data.id}`, { token: tokenB });
    assert.equal(delProdCross.status, 404);

    const movCross = await ctx.req('POST', `/api/v1/products/${prodA.body.data.id}/stock-movements`, {
      token: tokenB,
      body: { movement_type: 'restock', quantity_delta: 50 },
    });
    assert.equal(movCross.status, 404);

    const orderCross = await ctx.req('GET', `/api/v1/orders/${orderA.body.data.id}`, { token: tokenB });
    assert.equal(orderCross.status, 404);

    const refundCross = await ctx.req('POST', `/api/v1/orders/${orderA.body.data.id}/refund`, {
      token: tokenB,
      body: { reason: 'Attempt cross-tenant refund' },
    });
    assert.equal(refundCross.status, 404);

    // Branch B cannot reference Branch A category_id or product_id
    const prodCrossCat = await ctx.req('POST', '/api/v1/products', {
      token: tokenB,
      body: {
        category_id: catA.body.data.id,
        sku: 'HIJACK-1',
        name: 'Hijack Item',
        unit: 'each',
        price_cents: 100,
        cost_cents: 50,
      },
    });
    assert.equal(prodCrossCat.status, 404);

    const orderCrossProd = await ctx.req('POST', '/api/v1/orders', {
      token: tokenB,
      body: {
        payment_method: 'cash',
        items: [{ product_id: prodA.body.data.id, quantity: 1 }],
      },
    });
    assert.equal(orderCrossProd.status, 404);

    // Explicit tenant mismatch header / query / body probe returns 403 TENANT_MISMATCH
    const headerProbe = await ctx.req('GET', '/api/v1/products', {
      token: tokenB,
      headers: { 'X-Branch-Id': branchA.body.branch.id },
    });
    assert.equal(headerProbe.status, 403);
    assert.equal(headerProbe.body.error.code, 'TENANT_MISMATCH');

    const queryProbe = await ctx.req('GET', `/api/v1/products?branch_id=${branchA.body.branch.id}`, {
      token: tokenB,
    });
    assert.equal(queryProbe.status, 403);
    assert.equal(queryProbe.body.error.code, 'TENANT_MISMATCH');
  } finally {
    await ctx.cleanup();
  }
});

test('JWT authentication and role-based access control (RBAC)', async () => {
  const ctx = await startTestApp();
  try {
    const reg = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'OAK-01',
        branch_name: 'Oakwood Market',
        address: '12 Oakwood Ave',
        admin_name: 'Alice Admin',
        admin_email: 'admin@oak.test',
        admin_password: 'Password123!',
      },
    });
    const adminToken = reg.body.access_token;

    // Unauthenticated & tampered JWT checks
    const unauth = await ctx.req('GET', '/api/v1/products');
    assert.equal(unauth.status, 401);
    assert.equal(unauth.body.error.code, 'UNAUTHORIZED');

    const expiredJwt = signJwt(
      { sub: reg.body.user.id, branch_id: reg.body.branch.id, role: 'branch_admin' },
      ctx.app.config.jwtSecret,
      -10
    ).token;
    const expiredRes = await ctx.req('GET', '/api/v1/products', { token: expiredJwt });
    assert.equal(expiredRes.status, 401);

    // Create inventory_manager, cashier, and viewer
    for (const [email, name, role] of [
      ['inv@oak.test', 'Ivan Inv', 'inventory_manager'],
      ['cash@oak.test', 'Carl Cashier', 'cashier'],
      ['view@oak.test', 'Vera Viewer', 'viewer'],
    ]) {
      const created = await ctx.req('POST', '/api/v1/users', {
        token: adminToken,
        body: { email, full_name: name, role, password: 'Password123!' },
      });
      assert.equal(created.status, 201);
    }

    const login = async (email) =>
      (
        await ctx.req('POST', '/api/v1/auth/login', {
          body: { branch_code: 'OAK-01', email, password: 'Password123!' },
        })
      ).body.access_token;

    const invToken = await login('inv@oak.test');
    const cashToken = await login('cash@oak.test');
    const viewToken = await login('view@oak.test');

    // Viewer: read allowed, write forbidden
    assert.equal((await ctx.req('GET', '/api/v1/products', { token: viewToken })).status, 200);
    assert.equal(
      (await ctx.req('POST', '/api/v1/categories', { token: viewToken, body: { name: 'X', slug: 'x' } })).status,
      403
    );
    assert.equal((await ctx.req('GET', '/api/v1/audit-logs', { token: viewToken })).status, 403);

    // Inventory manager: can create category & product, cannot create user or view audit logs
    const cat = await ctx.req('POST', '/api/v1/categories', {
      token: invToken,
      body: { name: 'Bakery', slug: 'bakery' },
    });
    assert.equal(cat.status, 201);
    const prod = await ctx.req('POST', '/api/v1/products', {
      token: invToken,
      body: {
        category_id: cat.body.data.id,
        sku: 'BREAD-01',
        name: 'Sourdough',
        unit: 'each',
        price_cents: 500,
        cost_cents: 250,
        stock_qty: 20,
      },
    });
    assert.equal(prod.status, 201);
    assert.equal((await ctx.req('GET', '/api/v1/audit-logs', { token: invToken })).status, 403);

    // Cashier: can create order, cannot update product or refund order
    const forbiddenProdPatch = await ctx.req('PATCH', `/api/v1/products/${prod.body.data.id}`, {
      token: cashToken,
      body: { price_cents: 10 },
    });
    assert.equal(forbiddenProdPatch.status, 403);

    const order = await ctx.req('POST', '/api/v1/orders', {
      token: cashToken,
      body: { payment_method: 'upi', items: [{ product_id: prod.body.data.id, quantity: 4 }] },
    });
    assert.equal(order.status, 201);

    const forbiddenRefund = await ctx.req('POST', `/api/v1/orders/${order.body.data.id}/refund`, {
      token: cashToken,
      body: { reason: 'Test' },
    });
    assert.equal(forbiddenRefund.status, 403);

    // Branch admin: can refund order (restores stock) and view audit logs
    const refundOk = await ctx.req('POST', `/api/v1/orders/${order.body.data.id}/refund`, {
      token: adminToken,
      body: { reason: 'Wrong item' },
    });
    assert.equal(refundOk.status, 200);
    assert.equal(refundOk.body.data.status, 'refunded');

    const prodAfterRefund = await ctx.req('GET', `/api/v1/products/${prod.body.data.id}`, { token: adminToken });
    assert.equal(prodAfterRefund.body.data.stock_qty, 20);

    const auditLogs = await ctx.req('GET', '/api/v1/audit-logs', { token: adminToken });
    assert.equal(auditLogs.status, 200);
    assert.ok(auditLogs.body.data.length >= 4);
  } finally {
    await ctx.cleanup();
  }
});

test('Validation, pagination (cursor & offset), idempotency, optimistic locking, and OpenAPI docs', async () => {
  const ctx = await startTestApp();
  try {
    const reg = await ctx.req('POST', '/api/v1/auth/register-branch', {
      body: {
        branch_code: 'PAG-01',
        branch_name: 'Pagination Mart',
        address: '55 Main St',
        admin_name: 'Admin',
        admin_email: 'admin@pag.test',
        admin_password: 'Password123!',
      },
    });
    const token = reg.body.access_token;

    // Consistent error format on malformed JSON & validation error
    const badJson = await ctx.req('POST', '/api/v1/categories', { token, body: '{bad json' });
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.error.code, 'INVALID_JSON');
    assert.ok(badJson.body.error.request_id);

    const cat = await ctx.req('POST', '/api/v1/categories', {
      token,
      body: { name: 'Snacks', slug: 'snacks' },
    });

    const badProd = await ctx.req('POST', '/api/v1/products', {
      token,
      body: { category_id: cat.body.data.id, sku: 'S1', name: 'Chips', unit: 'invalid_unit', price_cents: -5, cost_cents: 10 },
    });
    assert.equal(badProd.status, 400);
    assert.equal(badProd.body.error.code, 'VALIDATION_ERROR');
    assert.ok(Array.isArray(badProd.body.error.details));

    // Create 5 products to test offset + cursor pagination
    const createdIds = [];
    for (let i = 1; i <= 5; i++) {
      const p = await ctx.req('POST', '/api/v1/products', {
        token,
        body: {
          category_id: cat.body.data.id,
          sku: `SNK-0${i}`,
          name: `Snack Item ${i}`,
          unit: 'pack',
          price_cents: 100 * i,
          cost_cents: 50 * i,
          stock_qty: 10,
        },
      });
      createdIds.push(p.body.data.id);
    }

    // Offset pagination
    const page1 = await ctx.req('GET', '/api/v1/products?page=1&limit=2', { token });
    assert.equal(page1.status, 200);
    assert.equal(page1.body.pagination.mode, 'offset');
    assert.equal(page1.body.pagination.total, 5);
    assert.equal(page1.body.pagination.total_pages, 3);
    assert.equal(page1.body.data.length, 2);

    // Cursor pagination traversal
    const seen = new Set();
    let cursor = null;
    do {
      const qs = cursor ? `?limit=2&cursor=${encodeURIComponent(cursor)}` : '?limit=2&cursor=';
      const url = cursor ? `/api/v1/products?limit=2&cursor=${encodeURIComponent(cursor)}` : '/api/v1/products?limit=2';
      const resp = await ctx.req('GET', url, { token });
      assert.equal(resp.status, 200);
      for (const item of resp.body.data) seen.add(item.id);
      cursor = resp.body.pagination.next_cursor;
    } while (cursor);
    assert.equal(seen.size, 5);

    // Reject combining page + cursor
    const badPag = await ctx.req('GET', '/api/v1/products?page=1&cursor=abc', { token });
    assert.equal(badPag.status, 400);

    // Optimistic locking conflict check
    const targetId = createdIds[0];
    const patchOk = await ctx.req('PATCH', `/api/v1/products/${targetId}`, {
      token,
      body: { price_cents: 199, version: 1 },
    });
    assert.equal(patchOk.status, 200);
    assert.equal(patchOk.body.data.version, 2);

    const patchStale = await ctx.req('PATCH', `/api/v1/products/${targetId}`, {
      token,
      body: { price_cents: 299, version: 1 },
    });
    assert.equal(patchStale.status, 409);
    assert.equal(patchStale.body.error.code, 'VERSION_CONFLICT');

    // Idempotent POS checkout + insufficient stock check
    const order1 = await ctx.req('POST', '/api/v1/orders', {
      token,
      headers: { 'Idempotency-Key': 'pos-idem-001' },
      body: { payment_method: 'card', items: [{ product_id: targetId, quantity: 4 }] },
    });
    assert.equal(order1.status, 201);
    assert.equal(order1.body.idempotent_replay, false);

    const orderReplay = await ctx.req('POST', '/api/v1/orders', {
      token,
      headers: { 'Idempotency-Key': 'pos-idem-001' },
      body: { payment_method: 'card', items: [{ product_id: targetId, quantity: 4 }] },
    });
    assert.equal(orderReplay.status, 200);
    assert.equal(orderReplay.body.idempotent_replay, true);
    assert.equal(orderReplay.body.data.id, order1.body.data.id);

    // Stock should only be decremented once (10 - 4 = 6)
    const afterOrder = await ctx.req('GET', `/api/v1/products/${targetId}`, { token });
    assert.equal(afterOrder.body.data.stock_qty, 6);

    const oversell = await ctx.req('POST', '/api/v1/orders', {
      token,
      body: { payment_method: 'cash', items: [{ product_id: targetId, quantity: 99 }] },
    });
    assert.equal(oversell.status, 409);
    assert.equal(oversell.body.error.code, 'INSUFFICIENT_STOCK');

    // OpenAPI & Docs check
    const openapi = await ctx.req('GET', '/openapi.json');
    assert.equal(openapi.status, 200);
    assert.equal(openapi.body.openapi, '3.1.0');
    assert.ok(openapi.body.paths['/api/v1/orders']);

    const docs = await ctx.req('GET', '/docs');
    assert.equal(docs.status, 200);
    assert.match(docs.body, /OpenAPI 3\.1 Explorer/);
  } finally {
    await ctx.cleanup();
  }
});
