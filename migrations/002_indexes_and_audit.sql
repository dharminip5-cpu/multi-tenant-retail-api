-- 002_indexes_and_audit.sql
-- Tenant-leading composite indexes for O(log N) keyset pagination and 10x query load,
-- plus branch-scoped audit logging for security and compliance.

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  metadata_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (branch_id) REFERENCES branches(id) ON DELETE CASCADE
);

-- Users indexes
CREATE INDEX IF NOT EXISTS idx_users_branch_role_active
  ON users (branch_id, role, is_active);

CREATE INDEX IF NOT EXISTS idx_users_branch_created_id
  ON users (branch_id, created_at DESC, id DESC);

-- Categories indexes
CREATE INDEX IF NOT EXISTS idx_categories_branch_name
  ON categories (branch_id, name);

CREATE INDEX IF NOT EXISTS idx_categories_branch_created_id
  ON categories (branch_id, created_at DESC, id DESC);

-- Products indexes (tenant-leading for isolation + keyset pagination + low-stock alerts)
CREATE INDEX IF NOT EXISTS idx_products_branch_created_id
  ON products (branch_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_products_branch_category_active
  ON products (branch_id, category_id, is_active);

CREATE INDEX IF NOT EXISTS idx_products_branch_barcode
  ON products (branch_id, barcode)
  WHERE barcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_products_branch_low_stock
  ON products (branch_id, is_active, stock_qty, reorder_level)
  WHERE is_active = 1;

-- Inventory movements indexes
CREATE INDEX IF NOT EXISTS idx_movements_branch_product_created
  ON inventory_movements (branch_id, product_id, created_at DESC, id DESC);

-- Orders indexes
CREATE INDEX IF NOT EXISTS idx_orders_branch_created_id
  ON orders (branch_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_branch_status_created
  ON orders (branch_id, status, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_branch_cashier_created
  ON orders (branch_id, cashier_id, created_at DESC);

-- Order items indexes
CREATE INDEX IF NOT EXISTS idx_order_items_branch_order
  ON order_items (branch_id, order_id);

-- Audit logs indexes
CREATE INDEX IF NOT EXISTS idx_audit_branch_created_id
  ON audit_logs (branch_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_audit_branch_action_created
  ON audit_logs (branch_id, action, created_at DESC);
