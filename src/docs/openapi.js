export function buildOpenApiSpec(serverUrl = 'http://127.0.0.1:3000') {
  const errRef = { $ref: '#/components/schemas/ErrorResponse' };
  const errorResponses = {
    400: { description: 'Validation or JSON parsing error', content: { 'application/json': { schema: errRef } } },
    401: { description: 'Missing, expired, or invalid JWT', content: { 'application/json': { schema: errRef } } },
    403: { description: 'Insufficient role permissions or cross-tenant mismatch', content: { 'application/json': { schema: errRef } } },
    404: { description: 'Resource not found in caller branch', content: { 'application/json': { schema: errRef } } },
    409: { description: 'Unique conflict, version mismatch, or insufficient stock', content: { 'application/json': { schema: errRef } } },
    429: { description: 'Branch rate limit exceeded', content: { 'application/json': { schema: errRef } } },
  };

  const paginationParams = [
    { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1 }, description: 'Offset page number (cannot combine with cursor)' },
    { name: 'cursor', in: 'query', schema: { type: 'string' }, description: 'Keyset cursor token from pagination.next_cursor (recommended for 10x scale)' },
  ];

  const authSec = [{ bearerAuth: [] }];

  return {
    openapi: '3.1.0',
    info: {
      title: 'Neighbourhood Supermarket Chain — Multi-Tenant Retail REST API',
      version: '1.0.0',
      description:
        'Shared-database multi-tenant REST API for supermarket branches with strict branch_id tenant isolation, JWT HS256 authentication, RBAC, keyset/offset pagination, optimistic concurrency, and idempotent POS checkout.',
    },
    servers: [{ url: serverUrl, description: 'Local API Server' }],
    tags: [
      { name: 'System', description: 'Health & documentation endpoints' },
      { name: 'Auth', description: 'Branch onboarding, JWT login, and session inspection' },
      { name: 'Users', description: 'Branch-scoped staff accounts and RBAC roles' },
      { name: 'Categories', description: 'Branch-scoped product departments/categories' },
      { name: 'Products', description: 'Branch inventory catalog & stock ledger' },
      { name: 'Orders', description: 'Idempotent POS checkout and refunds' },
      { name: 'Audit', description: 'Branch security & mutation audit trail' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'HS256 JWT containing sub, branch_id, branch_code, and role claims.',
        },
      },
      schemas: {
        ErrorDetail: {
          type: 'object',
          properties: {
            field: { type: 'string' },
            message: { type: 'string' },
          },
        },
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'status', 'request_id', 'timestamp'],
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string', example: 'Request validation failed' },
                status: { type: 'integer', example: 400 },
                request_id: { type: 'string', example: 'req_9f2a1...' },
                timestamp: { type: 'string', format: 'date-time' },
                details: {
                  oneOf: [
                    { type: 'array', items: { $ref: '#/components/schemas/ErrorDetail' } },
                    { type: 'object', additionalProperties: true },
                  ],
                },
              },
            },
          },
        },
        PaginationMeta: {
          type: 'object',
          required: ['mode', 'limit', 'count', 'total', 'has_next', 'next_cursor'],
          properties: {
            mode: { type: 'string', enum: ['cursor', 'offset'] },
            limit: { type: 'integer' },
            count: { type: 'integer' },
            total: { type: 'integer' },
            page: { type: 'integer', nullable: true },
            total_pages: { type: 'integer', nullable: true },
            has_next: { type: 'boolean' },
            next_cursor: { type: 'string', nullable: true },
          },
        },
        Branch: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            code: { type: 'string', example: 'OAK-01' },
            name: { type: 'string', example: 'Oakwood Fresh Market' },
            address: { type: 'string' },
            timezone: { type: 'string' },
            status: { type: 'string', enum: ['active', 'suspended'] },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        User: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            branch_id: { type: 'string' },
            email: { type: 'string', format: 'email' },
            full_name: { type: 'string' },
            role: { type: 'string', enum: ['branch_admin', 'inventory_manager', 'cashier', 'viewer'] },
            is_active: { type: 'boolean' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        Category: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            branch_id: { type: 'string' },
            name: { type: 'string' },
            slug: { type: 'string' },
            description: { type: 'string', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        Product: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            branch_id: { type: 'string' },
            category_id: { type: 'string' },
            category_name: { type: 'string' },
            sku: { type: 'string' },
            barcode: { type: 'string', nullable: true },
            name: { type: 'string' },
            unit: { type: 'string', enum: ['each', 'kg', 'g', 'litre', 'ml', 'pack'] },
            price_cents: { type: 'integer' },
            cost_cents: { type: 'integer' },
            stock_qty: { type: 'integer' },
            reorder_level: { type: 'integer' },
            is_active: { type: 'boolean' },
            low_stock: { type: 'boolean' },
            version: { type: 'integer' },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
        Order: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            branch_id: { type: 'string' },
            cashier_id: { type: 'string' },
            cashier_name: { type: 'string' },
            order_number: { type: 'string' },
            status: { type: 'string', enum: ['completed', 'cancelled', 'refunded'] },
            subtotal_cents: { type: 'integer' },
            tax_cents: { type: 'integer' },
            total_cents: { type: 'integer' },
            payment_method: { type: 'string', enum: ['cash', 'card', 'upi', 'wallet'] },
            idempotency_key: { type: 'string', nullable: true },
            created_at: { type: 'string', format: 'date-time' },
            updated_at: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          tags: ['System'],
          summary: 'Health and migration readiness check',
          responses: { 200: { description: 'Service and database status' } },
        },
      },
      '/openapi.json': {
        get: {
          tags: ['System'],
          summary: 'Download OpenAPI 3.1.0 specification',
          responses: { 200: { description: 'OpenAPI JSON document' } },
        },
      },
      '/docs': {
        get: {
          tags: ['System'],
          summary: 'Interactive API documentation explorer',
          responses: { 200: { description: 'HTML documentation UI' } },
        },
      },
      '/api/v1/auth/register-branch': {
        post: {
          tags: ['Auth'],
          summary: 'Register a new supermarket branch and initial branch_admin',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['branch_code', 'branch_name', 'address', 'admin_name', 'admin_email', 'admin_password'],
                  properties: {
                    branch_code: { type: 'string', example: 'OAK-01' },
                    branch_name: { type: 'string', example: 'Oakwood Fresh Market' },
                    address: { type: 'string', example: '12 Oakwood Ave' },
                    timezone: { type: 'string', example: 'America/New_York' },
                    admin_name: { type: 'string', example: 'Alice Manager' },
                    admin_email: { type: 'string', format: 'email', example: 'alice@oakwood.local' },
                    admin_password: { type: 'string', minLength: 8, example: 'StrongPass123!' },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Branch created and JWT issued' }, 400: errorResponses[400], 409: errorResponses[409] },
        },
      },
      '/api/v1/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Authenticate branch user and receive a tenant-scoped JWT',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['branch_code', 'email', 'password'],
                  properties: {
                    branch_code: { type: 'string', example: 'OAK-01' },
                    email: { type: 'string', format: 'email', example: 'alice@oakwood.local' },
                    password: { type: 'string', example: 'StrongPass123!' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'JWT issued' }, 400: errorResponses[400], 401: errorResponses[401] },
        },
      },
      '/api/v1/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'Get authenticated user, branch context, and RBAC permissions',
          security: authSec,
          responses: { 200: { description: 'Current session details' }, 401: errorResponses[401], 403: errorResponses[403] },
        },
      },
      '/api/v1/users': {
        get: {
          tags: ['Users'],
          summary: 'List staff users in caller branch',
          security: authSec,
          parameters: [...paginationParams, { name: 'role', in: 'query', schema: { type: 'string', enum: ['branch_admin', 'inventory_manager', 'cashier', 'viewer'] } }],
          responses: { 200: { description: 'Paginated user list' }, 401: errorResponses[401], 403: errorResponses[403] },
        },
        post: {
          tags: ['Users'],
          summary: 'Create a staff user in caller branch (branch_admin only)',
          security: authSec,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'full_name', 'role', 'password'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    full_name: { type: 'string' },
                    role: { type: 'string', enum: ['branch_admin', 'inventory_manager', 'cashier', 'viewer'] },
                    password: { type: 'string', minLength: 8 },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'User created' }, 400: errorResponses[400], 403: errorResponses[403], 409: errorResponses[409] },
        },
      },
      '/api/v1/users/{id}': {
        patch: {
          tags: ['Users'],
          summary: 'Update staff user role or active status (branch_admin only)',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    full_name: { type: 'string' },
                    role: { type: 'string', enum: ['branch_admin', 'inventory_manager', 'cashier', 'viewer'] },
                    is_active: { type: 'boolean' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'User updated' }, 403: errorResponses[403], 404: errorResponses[404] },
        },
      },
      '/api/v1/categories': {
        get: {
          tags: ['Categories'],
          summary: 'List product categories in caller branch',
          security: authSec,
          parameters: [...paginationParams, { name: 'q', in: 'query', schema: { type: 'string' } }],
          responses: { 200: { description: 'Paginated categories' }, 401: errorResponses[401] },
        },
        post: {
          tags: ['Categories'],
          summary: 'Create a category in caller branch',
          security: authSec,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name', 'slug'],
                  properties: {
                    name: { type: 'string', example: 'Fresh Produce' },
                    slug: { type: 'string', example: 'fresh-produce' },
                    description: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Category created' }, 400: errorResponses[400], 403: errorResponses[403], 409: errorResponses[409] },
        },
      },
      '/api/v1/categories/{id}': {
        patch: {
          tags: ['Categories'],
          summary: 'Update a category in caller branch',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { name: { type: 'string' }, slug: { type: 'string' }, description: { type: 'string' } },
                },
              },
            },
          },
          responses: { 200: { description: 'Category updated' }, 404: errorResponses[404] },
        },
        delete: {
          tags: ['Categories'],
          summary: 'Delete an unused category in caller branch (branch_admin only)',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Category deleted' }, 404: errorResponses[404], 409: errorResponses[409] },
        },
      },
      '/api/v1/products': {
        get: {
          tags: ['Products'],
          summary: 'List products in caller branch with filtering and pagination',
          security: authSec,
          parameters: [
            ...paginationParams,
            { name: 'category_id', in: 'query', schema: { type: 'string' } },
            { name: 'in_stock', in: 'query', schema: { type: 'boolean' } },
            { name: 'low_stock', in: 'query', schema: { type: 'boolean' } },
            { name: 'include_inactive', in: 'query', schema: { type: 'boolean' } },
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Search by name, SKU, or barcode' },
          ],
          responses: { 200: { description: 'Paginated product list' }, 401: errorResponses[401] },
        },
        post: {
          tags: ['Products'],
          summary: 'Create a product in caller branch',
          security: authSec,
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['category_id', 'sku', 'name', 'unit', 'price_cents', 'cost_cents'],
                  properties: {
                    category_id: { type: 'string' },
                    sku: { type: 'string', example: 'MILK-1L' },
                    barcode: { type: 'string', example: '8901234567890' },
                    name: { type: 'string', example: 'Organic Whole Milk 1L' },
                    unit: { type: 'string', enum: ['each', 'kg', 'g', 'litre', 'ml', 'pack'] },
                    price_cents: { type: 'integer', example: 399 },
                    cost_cents: { type: 'integer', example: 250 },
                    stock_qty: { type: 'integer', example: 50 },
                    reorder_level: { type: 'integer', example: 10 },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Product created' }, 400: errorResponses[400], 403: errorResponses[403], 404: errorResponses[404], 409: errorResponses[409] },
        },
      },
      '/api/v1/products/{id}': {
        get: {
          tags: ['Products'],
          summary: 'Get a single product in caller branch',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Product details' }, 404: errorResponses[404] },
        },
        patch: {
          tags: ['Products'],
          summary: 'Update product details with optional optimistic concurrency version',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    category_id: { type: 'string' },
                    sku: { type: 'string' },
                    name: { type: 'string' },
                    price_cents: { type: 'integer' },
                    cost_cents: { type: 'integer' },
                    reorder_level: { type: 'integer' },
                    is_active: { type: 'boolean' },
                    version: { type: 'integer' },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'Product updated' }, 404: errorResponses[404], 409: errorResponses[409] },
        },
        delete: {
          tags: ['Products'],
          summary: 'Deactivate a product in caller branch (branch_admin only)',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Product deactivated' }, 403: errorResponses[403], 404: errorResponses[404] },
        },
      },
      '/api/v1/products/{id}/stock-movements': {
        get: {
          tags: ['Products'],
          summary: 'List stock ledger movements for a product in caller branch',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }, ...paginationParams],
          responses: { 200: { description: 'Paginated stock movements' }, 404: errorResponses[404] },
        },
        post: {
          tags: ['Products'],
          summary: 'Record atomic restock, adjustment, or spoilage movement',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['movement_type', 'quantity_delta'],
                  properties: {
                    movement_type: { type: 'string', enum: ['restock', 'adjustment', 'spoilage'] },
                    quantity_delta: { type: 'integer', example: 25 },
                    reference_id: { type: 'string', example: 'PO-2026-041' },
                    note: { type: 'string', example: 'Morning dairy delivery' },
                  },
                },
              },
            },
          },
          responses: { 201: { description: 'Stock movement recorded' }, 400: errorResponses[400], 409: errorResponses[409] },
        },
      },
      '/api/v1/orders': {
        get: {
          tags: ['Orders'],
          summary: 'List POS orders in caller branch',
          security: authSec,
          parameters: [...paginationParams, { name: 'status', in: 'query', schema: { type: 'string', enum: ['completed', 'cancelled', 'refunded'] } }],
          responses: { 200: { description: 'Paginated orders' }, 401: errorResponses[401] },
        },
        post: {
          tags: ['Orders'],
          summary: 'Create an atomic POS checkout order (supports Idempotency-Key header)',
          security: authSec,
          parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['payment_method', 'items'],
                  properties: {
                    payment_method: { type: 'string', enum: ['cash', 'card', 'upi', 'wallet'] },
                    items: {
                      type: 'array',
                      minItems: 1,
                      items: {
                        type: 'object',
                        required: ['product_id', 'quantity'],
                        properties: {
                          product_id: { type: 'string' },
                          quantity: { type: 'integer', minimum: 1 },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: { 200: { description: 'Idempotent replay of existing order' }, 201: { description: 'Order completed' }, 400: errorResponses[400], 404: errorResponses[404], 409: errorResponses[409] },
        },
      },
      '/api/v1/orders/{id}': {
        get: {
          tags: ['Orders'],
          summary: 'Get order details with line items in caller branch',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { 200: { description: 'Order detail' }, 404: errorResponses[404] },
        },
      },
      '/api/v1/orders/{id}/refund': {
        post: {
          tags: ['Orders'],
          summary: 'Refund a completed order and atomically restore stock (branch_admin only)',
          security: authSec,
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { type: 'object', properties: { reason: { type: 'string' } } },
              },
            },
          },
          responses: { 200: { description: 'Order refunded' }, 403: errorResponses[403], 404: errorResponses[404], 409: errorResponses[409] },
        },
      },
      '/api/v1/audit-logs': {
        get: {
          tags: ['Audit'],
          summary: 'List security and mutation audit logs for caller branch (branch_admin only)',
          security: authSec,
          parameters: [...paginationParams, { name: 'action', in: 'query', schema: { type: 'string' } }],
          responses: { 200: { description: 'Paginated audit logs' }, 403: errorResponses[403] },
        },
      },
    },
  };
}

export function buildDocsHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Multi-Tenant Retail API — OpenAPI Explorer</title>
  <style>
    :root { --bg:#0f172a; --panel:#1e293b; --border:#334155; --text:#e2e8f0; --muted:#94a3b8; --accent:#38bdf8; --green:#22c55e; --amber:#f59e0b; --red:#ef4444; --blue:#3b82f6; }
    * { box-sizing: border-box; }
    body { margin:0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }
    header { padding:20px 28px; border-bottom:1px solid var(--border); background:#0b1220; display:flex; flex-wrap:wrap; gap:16px; align-items:center; justify-content:space-between; }
    h1 { margin:0; font-size:20px; }
    .sub { color:var(--muted); font-size:13px; margin-top:4px; }
    .auth-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
    input, textarea, select { background:#0f172a; color:var(--text); border:1px solid var(--border); border-radius:6px; padding:8px 10px; font-family: ui-monospace, Consolas, monospace; font-size:12px; }
    button { background:var(--accent); color:#082f49; border:0; border-radius:6px; padding:8px 14px; font-weight:600; cursor:pointer; }
    button.secondary { background:#334155; color:var(--text); }
    main { max-width:1100px; margin:24px auto; padding:0 20px 60px; }
    .tag { margin-top:24px; font-size:16px; font-weight:700; color:var(--accent); border-bottom:1px solid var(--border); padding-bottom:6px; }
    .op { background:var(--panel); border:1px solid var(--border); border-radius:8px; margin-top:12px; overflow:hidden; }
    .op-head { padding:12px 16px; display:flex; align-items:center; gap:12px; cursor:pointer; }
    .method { font-weight:700; font-size:12px; padding:3px 8px; border-radius:4px; min-width:64px; text-align:center; color:#0f172a; }
    .GET { background:var(--blue); color:#fff; } .POST { background:var(--green); } .PATCH { background:var(--amber); } .DELETE { background:var(--red); color:#fff; }
    .path { font-family: ui-monospace, Consolas, monospace; font-size:14px; font-weight:600; }
    .summary { color:var(--muted); font-size:13px; margin-left:auto; }
    .op-body { display:none; padding:16px; border-top:1px solid var(--border); background:#111827; }
    .op.open .op-body { display:block; }
    pre { background:#020617; padding:12px; border-radius:6px; overflow:auto; font-size:12px; border:1px solid var(--border); }
    .row { display:flex; gap:10px; margin-top:10px; flex-wrap:wrap; align-items:center; }
    label { font-size:12px; color:var(--muted); display:block; margin-bottom:4px; }
    .badge { font-size:11px; padding:2px 6px; border-radius:4px; background:#334155; color:var(--text); }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Multi-Tenant Retail API — OpenAPI 3.1 Explorer</h1>
      <div class="sub">Branch-isolated supermarket chain API · <a href="/openapi.json" style="color:var(--accent)">/openapi.json</a></div>
    </div>
    <div class="auth-bar">
      <input id="jwt" type="text" placeholder="Paste Bearer JWT here..." style="width:320px" />
      <button class="secondary" onclick="document.getElementById('jwt').value=''">Clear</button>
    </div>
  </header>
  <main id="app">Loading OpenAPI specification...</main>
  <script>
    (async function () {
      const spec = await (await fetch('/openapi.json')).json();
      const app = document.getElementById('app');
      const byTag = {};
      for (const [path, methods] of Object.entries(spec.paths)) {
        for (const [method, op] of Object.entries(methods)) {
          const tag = (op.tags && op.tags[0]) || 'General';
          byTag[tag] = byTag[tag] || [];
          byTag[tag].push({ path, method: method.toUpperCase(), op });
        }
      }
      app.innerHTML = '';
      for (const [tag, items] of Object.entries(byTag)) {
        const h = document.createElement('div');
        h.className = 'tag';
        h.textContent = tag;
        app.appendChild(h);
        for (const item of items) {
          const card = document.createElement('div');
          card.className = 'op';
          const hasAuth = Boolean(item.op.security);
          const sampleBody = extractSample(item.op.requestBody);
          card.innerHTML = \`
            <div class="op-head">
              <span class="method \${item.method}">\${item.method}</span>
              <span class="path">\${item.path}</span>
              \${hasAuth ? '<span class="badge">JWT</span>' : '<span class="badge">Public</span>'}
              <span class="summary">\${item.op.summary || ''}</span>
            </div>
            <div class="op-body">
              <div class="row">
                <div style="flex:1;min-width:240px">
                  <label>Path & Query</label>
                  <input class="url-input" style="width:100%" value="\${item.path}" />
                </div>
                <button class="exec-btn">Execute</button>
              </div>
              \${item.op.requestBody ? \`<div style="margin-top:10px"><label>JSON Body</label><textarea class="body-input" rows="5" style="width:100%">\${JSON.stringify(sampleBody, null, 2)}</textarea></div>\` : ''}
              <pre class="resp-box">Click Execute to call endpoint...</pre>
            </div>\`;
          card.querySelector('.op-head').onclick = () => card.classList.toggle('open');
          card.querySelector('.exec-btn').onclick = async () => {
            const url = card.querySelector('.url-input').value;
            const headers = {};
            const jwt = document.getElementById('jwt').value.trim();
            if (jwt) headers['Authorization'] = 'Bearer ' + jwt;
            const opts = { method: item.method, headers };
            const bodyEl = card.querySelector('.body-input');
            if (bodyEl) {
              headers['Content-Type'] = 'application/json';
              opts.body = bodyEl.value;
            }
            const r = await fetch(url, opts);
            const txt = await r.text();
            let formatted = txt;
            try { formatted = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
            card.querySelector('.resp-box').textContent = 'HTTP ' + r.status + '\\n' + formatted;
          };
          app.appendChild(card);
        }
      }
      function extractSample(rb) {
        const schema = rb?.content?.['application/json']?.schema;
        if (!schema?.properties) return {};
        const out = {};
        for (const [k, v] of Object.entries(schema.properties)) {
          if (v.example !== undefined) out[k] = v.example;
          else if (v.type === 'integer') out[k] = 1;
          else if (v.type === 'boolean') out[k] = true;
          else if (v.type === 'array') out[k] = [];
          else out[k] = '';
        }
        return out;
      }
    })();
  </script>
</body>
</html>`;
}
