import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { seedDatabase } from '../src/db/seed.js';

async function runDemo() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retail-demo-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'demo.db'),
  });
  seedDatabase(app.db);

  try {
    const show = (title, res) => {
      console.log(`\n=== ${title} (HTTP ${res.status}) ===`);
      console.log(JSON.stringify(res.body, null, 2));
    };

    show('1. GET /health', await app.inject({ method: 'GET', url: '/health' }));

    const oakLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { branch_code: 'OAK-01', email: 'admin@oakwood.retail', password: 'Password123!' },
    });
    show('2. POST /api/v1/auth/login (OAK-01 Branch Admin)', {
      status: oakLogin.status,
      body: {
        ...oakLogin.body,
        access_token: `${oakLogin.body.access_token.slice(0, 32)}...<truncated>`,
      },
    });
    const oakToken = oakLogin.body.access_token;

    const rivLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { branch_code: 'RIV-02', email: 'admin@riverside.retail', password: 'Password123!' },
    });
    const rivToken = rivLogin.body.access_token;

    const oakProducts = await app.inject({
      method: 'GET',
      url: '/api/v1/products?limit=2',
      headers: { Authorization: `Bearer ${oakToken}` },
    });
    show('3. GET /api/v1/products?limit=2 (OAK-01 sees ONLY Oakwood SKUs)', oakProducts);

    const rivProducts = await app.inject({
      method: 'GET',
      url: '/api/v1/products?limit=2',
      headers: { Authorization: `Bearer ${rivToken}` },
    });
    show('4. GET /api/v1/products?limit=2 (RIV-02 sees ONLY Riverside SKUs)', rivProducts);

    const oakProductId = oakProducts.body.data[0].id;
    const crossRead = await app.inject({
      method: 'GET',
      url: `/api/v1/products/${oakProductId}`,
      headers: { Authorization: `Bearer ${rivToken}` },
    });
    show(`5. Cross-tenant probe: RIV-02 GET /api/v1/products/${oakProductId}`, crossRead);

    const oakCashier = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { branch_code: 'OAK-01', email: 'cashier@oakwood.retail', password: 'Password123!' },
    });
    const cashierToken = oakCashier.body.access_token;

    const orderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      headers: {
        Authorization: `Bearer ${cashierToken}`,
        'Idempotency-Key': 'demo-checkout-1',
      },
      body: {
        payment_method: 'upi',
        items: [{ product_id: oakProductId, quantity: 2 }],
      },
    });
    show('6. POST /api/v1/orders (OAK-01 Cashier POS checkout)', orderRes);

    const rbacDeny = await app.inject({
      method: 'POST',
      url: `/api/v1/orders/${orderRes.body.data.id}/refund`,
      headers: { Authorization: `Bearer ${cashierToken}` },
      body: { reason: 'Cashier attempting admin-only refund' },
    });
    show('7. RBAC enforcement: Cashier attempting refund', rbacDeny);
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runDemo();
