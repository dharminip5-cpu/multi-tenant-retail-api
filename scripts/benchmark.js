import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function runBenchmark() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retail-bench-'));
  const app = createApp({
    port: 0,
    host: '127.0.0.1',
    dbPath: path.join(tmpDir, 'bench.db'),
    rateLimitPerMin: 1000000,
  });

  try {
    // Provision 5 branches with 20 products each
    const tenants = [];
    for (let b = 1; b <= 5; b++) {
      const reg = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/register-branch',
          body: {
            branch_code: `BR-${String(b).padStart(2, '0')}`,
            branch_name: `Benchmark Branch ${b}`,
            address: `${b}00 Market Street`,
            admin_name: `Admin ${b}`,
            admin_email: `admin${b}@bench.test`,
            admin_password: 'Password123!',
          },
        })
      ).body;

      const cat = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/categories',
          headers: { Authorization: `Bearer ${reg.access_token}` },
          body: { name: 'Groceries', slug: 'groceries' },
        })
      ).body;

      const productIds = [];
      for (let p = 1; p <= 20; p++) {
        const prod = (
          await app.inject({
            method: 'POST',
            url: '/api/v1/products',
            headers: { Authorization: `Bearer ${reg.access_token}` },
            body: {
              category_id: cat.data.id,
              sku: `SKU-${b}-${p}`,
              name: `Product ${b}-${p}`,
              unit: 'each',
              price_cents: 299,
              cost_cents: 150,
              stock_qty: 100000,
            },
          })
        ).body;
        productIds.push(prod.data.id);
      }

      tenants.push({ token: reg.access_token, productIds });
    }

    // Run 600 concurrent mixed requests (6:1 read:write ratio matching 10x model)
    const totalRequests = 600;
    const concurrency = 24;
    const latencies = [];
    let errors = 0;
    let nextIdx = 0;

    const startAll = performance.now();

    async function worker() {
      while (true) {
        const idx = nextIdx++;
        if (idx >= totalRequests) break;
        const tenant = tenants[idx % tenants.length];
        const isWrite = idx % 7 === 0;
        const t0 = performance.now();
        let res;
        if (isWrite) {
          const prodId = tenant.productIds[idx % tenant.productIds.length];
          res = await app.inject({
            method: 'POST',
            url: '/api/v1/orders',
            headers: {
              Authorization: `Bearer ${tenant.token}`,
              'Idempotency-Key': `bench-${idx}`,
            },
            body: {
              payment_method: 'card',
              items: [{ product_id: prodId, quantity: 1 }],
            },
          });
        } else {
          res = await app.inject({
            method: 'GET',
            url: '/api/v1/products?limit=20',
            headers: { Authorization: `Bearer ${tenant.token}` },
          });
        }
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        if (res.status >= 400) errors++;
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const totalMs = performance.now() - startAll;
    latencies.sort((a, b) => a - b);

    console.log(
      JSON.stringify(
        {
          mode: 'in-process HTTP pipeline (6:1 read/write)',
          total_requests: totalRequests,
          concurrency,
          errors,
          total_ms: Number(totalMs.toFixed(2)),
          throughput_rps: Number(((totalRequests / totalMs) * 1000).toFixed(2)),
          latency_ms: {
            min: Number(latencies[0].toFixed(2)),
            p50: Number(percentile(latencies, 50).toFixed(2)),
            p95: Number(percentile(latencies, 95).toFixed(2)),
            p99: Number(percentile(latencies, 99).toFixed(2)),
            max: Number(latencies[latencies.length - 1].toFixed(2)),
          },
        },
        null,
        2
      )
    );
  } finally {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runBenchmark();
