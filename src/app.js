import http from 'node:http';
import { Readable } from 'node:stream';
import { loadConfig } from './config.js';
import { openDatabase } from './db/connection.js';
import { getAppliedMigrations, runMigrations } from './db/migrate.js';
import { forTenant } from './db/tenantDb.js';
import {
  ConflictError,
  NotFoundError,
  TenantMismatchError,
  UnauthorizedError,
  ValidationError,
  formatErrorResponse,
} from './errors.js';
import { readJsonBody, Router, sendHtml, sendJson } from './http/router.js';
import { listAuditLogs, logAudit } from './repositories/auditRepo.js';
import {
  findBranchByCode,
  findUserForLogin,
  getBranchById,
  registerBranchWithAdmin,
} from './repositories/branchRepo.js';
import {
  createCategory,
  createProduct,
  deactivateProduct,
  deleteCategory,
  getCategoryById,
  getProductById,
  listCategories,
  listProducts,
  listStockMovements,
  recordStockMovement,
  updateCategory,
  updateProduct,
} from './repositories/catalogRepo.js';
import { createOrder, getOrderById, listOrders, refundOrder } from './repositories/orderRepo.js';
import { createUser, listUsers, updateUser } from './repositories/userRepo.js';
import { newId, signJwt, verifyJwt, verifyPassword } from './security/crypto.js';
import { TenantRateLimiter } from './security/rateLimiter.js';
import { getPermissionsForRole, requirePermission, ROLES } from './security/rbac.js';
import { parsePaginationParams } from './utils/pagination.js';
import { validateBody } from './validation/validator.js';
import { buildDocsHtml, buildOpenApiSpec } from './docs/openapi.js';

export function createApp(configOverrides = {}) {
  const config = loadConfig(configOverrides);
  const db = openDatabase(config.dbPath);
  runMigrations(db, config.migrationsDir);

  const limiter = new TenantRateLimiter(config.rateLimitPerMin);
  const router = new Router();

  function authenticate(req, url, body) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing or malformed Authorization: Bearer <token> header');
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const claims = verifyJwt(token, config.jwtSecret);

    const branch = getBranchById(db, claims.branch_id);
    if (!branch || branch.status !== 'active') {
      throw new UnauthorizedError('Branch is inactive or does not exist');
    }

    const tdb = forTenant(db, claims.branch_id);
    const user = tdb.get(
      'SELECT id, branch_id, email, full_name, role, is_active FROM users WHERE branch_id = @branch_id AND id = @id',
      { id: claims.sub }
    );
    if (!user || !user.is_active) {
      throw new UnauthorizedError('User account is inactive or no longer exists');
    }

    // Explicit cross-tenant probe protection: reject any mismatched header/query/body branch_id
    const headerBranch = req.headers['x-branch-id'];
    const queryBranch = url.searchParams.get('branch_id');
    const bodyBranch = body && typeof body === 'object' ? body.branch_id : undefined;

    for (const supplied of [headerBranch, queryBranch, bodyBranch]) {
      if (supplied && supplied !== claims.branch_id) {
        logAudit(tdb, {
          actorUserId: user.id,
          action: 'security.tenant_mismatch_attempt',
          resourceType: 'branch',
          resourceId: String(supplied),
          metadata: { path: url.pathname, method: req.method },
        });
        throw new TenantMismatchError();
      }
    }

    const rateInfo = limiter.consume(claims.branch_id);
    return {
      auth: {
        userId: user.id,
        branchId: user.branch_id,
        email: user.email,
        fullName: user.full_name,
        role: user.role,
        branchCode: branch.code,
        branchName: branch.name,
      },
      tdb,
      rateHeaders: {
        'X-RateLimit-Limit': String(rateInfo.limit),
        'X-RateLimit-Remaining': String(rateInfo.remaining),
        'X-RateLimit-Reset': String(rateInfo.resetSec),
      },
    };
  }

  // Health & Docs
  router.get('/health', ({ res }) => {
    const migrations = getAppliedMigrations(db);
    sendJson(res, 200, {
      status: 'ok',
      service: 'multi-tenant-retail-api',
      timestamp: new Date().toISOString(),
      database: {
        connected: true,
        applied_migrations: migrations.map((m) => m.version),
      },
    });
  });

  router.get('/openapi.json', ({ req, res }) => {
    const host = req.headers.host ?? `${config.host}:${config.port}`;
    const spec = buildOpenApiSpec(`http://${host}`);
    sendJson(res, 200, spec);
  });

  router.get('/docs', ({ res }) => {
    sendHtml(res, 200, buildDocsHtml());
  });

  // Auth & Branch Onboarding
  router.post('/api/v1/auth/register-branch', async ({ req, res }) => {
    const rateInfo = limiter.consume(`ip:${req.socket?.remoteAddress ?? 'local'}`);
    const body = await readJsonBody(req);
    const input = validateBody(body, {
      branch_code: { type: 'string', required: true, minLength: 3, maxLength: 20, format: 'branch_code' },
      branch_name: { type: 'string', required: true, minLength: 2, maxLength: 100 },
      address: { type: 'string', required: true, minLength: 5, maxLength: 200 },
      timezone: { type: 'string', minLength: 2, maxLength: 60 },
      admin_name: { type: 'string', required: true, minLength: 2, maxLength: 100 },
      admin_email: { type: 'string', required: true, format: 'email', maxLength: 120 },
      admin_password: { type: 'string', required: true, minLength: 8, maxLength: 128 },
    });

    const { branch, user } = registerBranchWithAdmin(db, input);
    const jwt = signJwt(
      { sub: user.id, branch_id: branch.id, branch_code: branch.code, role: user.role, email: user.email },
      config.jwtSecret,
      config.jwtExpiresInSec
    );

    sendJson(
      res,
      201,
      {
        branch,
        user,
        access_token: jwt.token,
        token_type: 'Bearer',
        expires_in: jwt.expiresIn,
        expires_at: jwt.expiresAt,
      },
      {
        'X-RateLimit-Limit': String(rateInfo.limit),
        'X-RateLimit-Remaining': String(rateInfo.remaining),
      }
    );
  });

  router.post('/api/v1/auth/login', async ({ req, res }) => {
    const rateInfo = limiter.consume(`ip:${req.socket?.remoteAddress ?? 'local'}`);
    const body = await readJsonBody(req);
    const input = validateBody(body, {
      branch_code: { type: 'string', required: true, minLength: 3, maxLength: 20, format: 'branch_code' },
      email: { type: 'string', required: true, format: 'email' },
      password: { type: 'string', required: true, minLength: 1 },
    });

    const branch = findBranchByCode(db, input.branch_code);
    if (!branch || branch.status !== 'active') {
      throw new UnauthorizedError('Invalid branch code or credentials');
    }

    const tdb = forTenant(db, branch.id);
    const user = findUserForLogin(tdb, input.email);
    if (!user || !user.is_active || !verifyPassword(input.password, user.password_hash)) {
      throw new UnauthorizedError('Invalid branch code or credentials');
    }

    logAudit(tdb, {
      actorUserId: user.id,
      action: 'auth.login',
      resourceType: 'user',
      resourceId: user.id,
    });

    const jwt = signJwt(
      { sub: user.id, branch_id: branch.id, branch_code: branch.code, role: user.role, email: user.email },
      config.jwtSecret,
      config.jwtExpiresInSec
    );

    sendJson(
      res,
      200,
      {
        access_token: jwt.token,
        token_type: 'Bearer',
        expires_in: jwt.expiresIn,
        expires_at: jwt.expiresAt,
        user: {
          id: user.id,
          branch_id: user.branch_id,
          email: user.email,
          full_name: user.full_name,
          role: user.role,
        },
        branch: {
          id: branch.id,
          code: branch.code,
          name: branch.name,
        },
      },
      {
        'X-RateLimit-Limit': String(rateInfo.limit),
        'X-RateLimit-Remaining': String(rateInfo.remaining),
      }
    );
  });

  router.get('/api/v1/auth/me', ({ req, res, url }) => {
    const { auth, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'branch:read');
    sendJson(
      res,
      200,
      {
        user: {
          id: auth.userId,
          email: auth.email,
          full_name: auth.fullName,
          role: auth.role,
          permissions: getPermissionsForRole(auth.role),
        },
        branch: {
          id: auth.branchId,
          code: auth.branchCode,
          name: auth.branchName,
        },
      },
      rateHeaders
    );
  });

  // Branch Staff Users
  router.get('/api/v1/users', ({ req, res, url }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'users:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    const role = url.searchParams.get('role') || undefined;
    if (role && !ROLES.includes(role)) {
      throw new ValidationError('Invalid role filter', [{ field: 'role', message: `Must be one of: ${ROLES.join(', ')}` }]);
    }
    sendJson(res, 200, listUsers(tdb, { pagination, role }), rateHeaders);
  });

  router.post('/api/v1/users', async ({ req, res, url }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'users:write');
    const input = validateBody(body, {
      email: { type: 'string', required: true, format: 'email', maxLength: 120 },
      full_name: { type: 'string', required: true, minLength: 2, maxLength: 100 },
      role: { type: 'string', required: true, enum: ROLES },
      password: { type: 'string', required: true, minLength: 8, maxLength: 128 },
    });
    const created = createUser(tdb, auth.userId, input);
    sendJson(res, 201, { data: created }, rateHeaders);
  });

  router.patch('/api/v1/users/:id', async ({ req, res, url, params }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'users:write');
    const input = validateBody(body, {
      full_name: { type: 'string', minLength: 2, maxLength: 100 },
      role: { type: 'string', enum: ROLES },
      is_active: { type: 'boolean' },
    });
    const updated = updateUser(tdb, auth.userId, params.id, input);
    sendJson(res, 200, { data: updated }, rateHeaders);
  });

  // Categories
  router.get('/api/v1/categories', ({ req, res, url }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'categories:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    const q = url.searchParams.get('q')?.trim() || undefined;
    sendJson(res, 200, listCategories(tdb, { pagination, q }), rateHeaders);
  });

  router.post('/api/v1/categories', async ({ req, res, url }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'categories:write');
    const input = validateBody(body, {
      name: { type: 'string', required: true, minLength: 2, maxLength: 80 },
      slug: { type: 'string', required: true, minLength: 2, maxLength: 80, format: 'slug' },
      description: { type: 'string', maxLength: 300 },
    });
    const created = createCategory(tdb, auth.userId, input);
    sendJson(res, 201, { data: created }, rateHeaders);
  });

  router.patch('/api/v1/categories/:id', async ({ req, res, url, params }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'categories:write');
    const input = validateBody(body, {
      name: { type: 'string', minLength: 2, maxLength: 80 },
      slug: { type: 'string', minLength: 2, maxLength: 80, format: 'slug' },
      description: { type: 'string', maxLength: 300 },
    });
    const updated = updateCategory(tdb, auth.userId, params.id, input);
    sendJson(res, 200, { data: updated }, rateHeaders);
  });

  router.delete('/api/v1/categories/:id', ({ req, res, url, params }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'categories:delete');
    deleteCategory(tdb, auth.userId, params.id);
    sendJson(res, 200, { deleted: true, id: params.id }, rateHeaders);
  });

  // Products
  router.get('/api/v1/products', ({ req, res, url }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'products:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    const categoryId = url.searchParams.get('category_id') || undefined;
    const inStock = url.searchParams.get('in_stock') === 'true';
    const lowStock = url.searchParams.get('low_stock') === 'true';
    const includeInactive = url.searchParams.get('include_inactive') === 'true';
    const q = url.searchParams.get('q')?.trim() || undefined;
    sendJson(
      res,
      200,
      listProducts(tdb, { pagination, categoryId, inStock, lowStock, activeOnly: !includeInactive, q }),
      rateHeaders
    );
  });

  router.get('/api/v1/products/:id', ({ req, res, url, params }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'products:read');
    sendJson(res, 200, { data: getProductById(tdb, params.id) }, rateHeaders);
  });

  router.post('/api/v1/products', async ({ req, res, url }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'products:write');
    const input = validateBody(body, {
      category_id: { type: 'string', required: true, minLength: 3, maxLength: 64 },
      sku: { type: 'string', required: true, minLength: 2, maxLength: 40 },
      barcode: { type: 'string', minLength: 4, maxLength: 64 },
      name: { type: 'string', required: true, minLength: 2, maxLength: 120 },
      unit: { type: 'string', required: true, enum: ['each', 'kg', 'g', 'litre', 'ml', 'pack'] },
      price_cents: { type: 'integer', required: true, min: 0, max: 100000000 },
      cost_cents: { type: 'integer', required: true, min: 0, max: 100000000 },
      stock_qty: { type: 'integer', min: 0, max: 1000000 },
      reorder_level: { type: 'integer', min: 0, max: 100000 },
    });
    const created = createProduct(tdb, auth.userId, input);
    sendJson(res, 201, { data: created }, rateHeaders);
  });

  router.patch('/api/v1/products/:id', async ({ req, res, url, params }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'products:write');
    const input = validateBody(body, {
      category_id: { type: 'string', minLength: 3, maxLength: 64 },
      sku: { type: 'string', minLength: 2, maxLength: 40 },
      barcode: { type: 'string', minLength: 4, maxLength: 64 },
      name: { type: 'string', minLength: 2, maxLength: 120 },
      unit: { type: 'string', enum: ['each', 'kg', 'g', 'litre', 'ml', 'pack'] },
      price_cents: { type: 'integer', min: 0, max: 100000000 },
      cost_cents: { type: 'integer', min: 0, max: 100000000 },
      reorder_level: { type: 'integer', min: 0, max: 100000 },
      is_active: { type: 'boolean' },
      version: { type: 'integer', min: 1 },
    });
    const updated = updateProduct(tdb, auth.userId, params.id, input);
    sendJson(res, 200, { data: updated }, rateHeaders);
  });

  router.delete('/api/v1/products/:id', ({ req, res, url, params }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'products:delete');
    deactivateProduct(tdb, auth.userId, params.id);
    sendJson(res, 200, { deactivated: true, id: params.id }, rateHeaders);
  });

  // Inventory Stock Movements
  router.post('/api/v1/products/:id/stock-movements', async ({ req, res, url, params }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'inventory:write');
    const input = validateBody(body, {
      movement_type: { type: 'string', required: true, enum: ['restock', 'adjustment', 'spoilage'] },
      quantity_delta: { type: 'integer', required: true, min: -100000, max: 100000, nonZero: true },
      reference_id: { type: 'string', maxLength: 80 },
      note: { type: 'string', maxLength: 300 },
    });
    const result = recordStockMovement(tdb, auth.userId, params.id, input);
    sendJson(res, 201, { data: result }, rateHeaders);
  });

  router.get('/api/v1/products/:id/stock-movements', ({ req, res, url, params }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'products:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    sendJson(res, 200, listStockMovements(tdb, params.id, { pagination }), rateHeaders);
  });

  // Orders (POS Checkout & Refunds)
  router.get('/api/v1/orders', ({ req, res, url }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'orders:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    const status = url.searchParams.get('status') || undefined;
    if (status && !['completed', 'cancelled', 'refunded'].includes(status)) {
      throw new ValidationError('Invalid order status filter', [
        { field: 'status', message: 'Must be one of: completed, cancelled, refunded' },
      ]);
    }
    sendJson(res, 200, listOrders(tdb, { pagination, status }), rateHeaders);
  });

  router.get('/api/v1/orders/:id', ({ req, res, url, params }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'orders:read');
    sendJson(res, 200, { data: getOrderById(tdb, params.id) }, rateHeaders);
  });

  router.post('/api/v1/orders', async ({ req, res, url }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'orders:write');
    const input = validateBody(body, {
      payment_method: { type: 'string', required: true, enum: ['cash', 'card', 'upi', 'wallet'] },
      items: {
        type: 'array',
        required: true,
        minItems: 1,
        maxItems: 100,
        itemSchema: {
          product_id: { type: 'string', required: true, minLength: 3, maxLength: 64 },
          quantity: { type: 'integer', required: true, min: 1, max: 10000 },
        },
      },
    });
    const idempotencyKey = req.headers['idempotency-key'] ? String(req.headers['idempotency-key']).trim() : null;
    const { order, idempotentReplay } = createOrder(tdb, auth.userId, input, {
      idempotencyKey,
      taxBps: config.defaultTaxBps,
    });
    sendJson(
      res,
      idempotentReplay ? 200 : 201,
      { data: order, idempotent_replay: idempotentReplay },
      rateHeaders
    );
  });

  router.post('/api/v1/orders/:id/refund', async ({ req, res, url, params }) => {
    const body = await readJsonBody(req);
    const { auth, tdb, rateHeaders } = authenticate(req, url, body);
    requirePermission(auth, 'orders:refund');
    const input = validateBody(body, {
      reason: { type: 'string', minLength: 3, maxLength: 200 },
    });
    const refunded = refundOrder(tdb, auth.userId, params.id, input.reason);
    sendJson(res, 200, { data: refunded }, rateHeaders);
  });

  // Audit Logs
  router.get('/api/v1/audit-logs', ({ req, res, url }) => {
    const { auth, tdb, rateHeaders } = authenticate(req, url);
    requirePermission(auth, 'audit:read');
    const pagination = parsePaginationParams(url.searchParams, config);
    const action = url.searchParams.get('action') || undefined;
    sendJson(res, 200, listAuditLogs(tdb, { pagination, action }), rateHeaders);
  });

  async function handleRequest(req, res) {
    const requestId = req.headers['x-request-id'] ? String(req.headers['x-request-id']) : newId('req');
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    try {
      const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
      const matched = router.match(req.method, url.pathname);
      if (!matched) {
        throw new NotFoundError('Endpoint');
      }
      await matched.handler({ req, res, url, params: matched.params, requestId });
    } catch (err) {
      // Translate SQLite constraint errors cleanly if any surface
      let mapped = err;
      if (err?.code === 'ERR_SQLITE_ERROR' || /UNIQUE constraint failed/i.test(err?.message ?? '')) {
        if (/UNIQUE constraint failed/i.test(err.message)) {
          mapped = new ConflictError('Duplicate unique resource value');
        }
      }
      const { status, payload } = formatErrorResponse(mapped, requestId);
      const extraHeaders = mapped.retryAfterSec ? { 'Retry-After': String(mapped.retryAfterSec) } : {};
      sendJson(res, status, payload, extraHeaders);
    }
  }

  const server = http.createServer(handleRequest);

  async function inject({ method = 'GET', url = '/', headers = {}, body = undefined } = {}) {
    const lowerHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      lowerHeaders[k.toLowerCase()] = v;
    }
    let rawBody = null;
    if (body !== undefined) {
      rawBody = typeof body === 'string' ? body : JSON.stringify(body);
      if (!lowerHeaders['content-type'] && typeof body !== 'string') {
        lowerHeaders['content-type'] = 'application/json';
      }
    }

    const req = Readable.from(rawBody !== null ? [Buffer.from(rawBody, 'utf8')] : []);
    req.method = method.toUpperCase();
    req.url = url;
    req.headers = { host: `${config.host}:${config.port}`, ...lowerHeaders };
    req.socket = { remoteAddress: '127.0.0.1' };

    return new Promise((resolve, reject) => {
      const resHeaders = {};
      let statusCode = 200;
      const chunks = [];

      const res = {
        setHeader(name, value) {
          resHeaders[name.toLowerCase()] = value;
        },
        writeHead(status, hdrs = {}) {
          statusCode = status;
          for (const [k, v] of Object.entries(hdrs)) {
            resHeaders[k.toLowerCase()] = v;
          }
        },
        end(chunk) {
          if (chunk !== undefined && chunk !== null) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
          }
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // keep text (e.g., HTML /docs)
          }
          resolve({ status: statusCode, headers: resHeaders, body: parsed, rawBody: text });
        },
      };

      handleRequest(req, res).catch(reject);
    });
  }

  return {
    config,
    db,
    server,
    inject,
    close() {
      return new Promise((resolve) => {
        if (server.listening) {
          server.close(() => {
            db.close();
            resolve();
          });
        } else {
          db.close();
          resolve();
        }
      });
    },
  };
}
