import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { newId } from '../security/crypto.js';
import { buildPaginatedResult } from '../utils/pagination.js';
import { logAudit } from './auditRepo.js';

export function listCategories(tdb, { pagination, q }) {
  const conditions = ['branch_id = @branch_id'];
  const params = {};

  if (q) {
    conditions.push('(name LIKE @q OR slug LIKE @q)');
    params.q = `%${q}%`;
  }

  const totalRow = tdb.get(
    `SELECT COUNT(*) AS total FROM categories WHERE ${conditions.join(' AND ')}`,
    params
  );

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(created_at < @cursor_created_at OR (created_at = @cursor_created_at AND id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT id, branch_id, name, slug, description, created_at, updated_at
       FROM categories
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows, pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT id, branch_id, name, slug, description, created_at, updated_at
     FROM categories
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC, id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows, pagination, totalRow.total);
}

export function getCategoryById(tdb, categoryId) {
  const row = tdb.get(
    `SELECT id, branch_id, name, slug, description, created_at, updated_at
     FROM categories
     WHERE branch_id = @branch_id AND id = @id`,
    { id: categoryId }
  );
  if (!row) throw new NotFoundError('Category');
  return row;
}

export function createCategory(tdb, actorUserId, input) {
  const existing = tdb.get('SELECT id FROM categories WHERE branch_id = @branch_id AND slug = @slug', {
    slug: input.slug,
  });
  if (existing) {
    throw new ConflictError(`Category slug '${input.slug}' already exists in this branch`, 'CATEGORY_SLUG_EXISTS');
  }

  const id = newId('cat');
  const now = new Date().toISOString();

  return tdb.transaction(() => {
    tdb.run(
      `INSERT INTO categories (branch_id, id, name, slug, description, created_at, updated_at)
       VALUES (@branch_id, @id, @name, @slug, @description, @created_at, @updated_at)`,
      {
        id,
        name: input.name,
        slug: input.slug,
        description: input.description ?? null,
        created_at: now,
        updated_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId,
      action: 'category.created',
      resourceType: 'category',
      resourceId: id,
      metadata: { slug: input.slug },
    });

    return getCategoryById(tdb, id);
  });
}

export function updateCategory(tdb, actorUserId, categoryId, input) {
  const existing = getCategoryById(tdb, categoryId);
  if (input.slug && input.slug !== existing.slug) {
    const clash = tdb.get('SELECT id FROM categories WHERE branch_id = @branch_id AND slug = @slug', {
      slug: input.slug,
    });
    if (clash) {
      throw new ConflictError(`Category slug '${input.slug}' already exists in this branch`, 'CATEGORY_SLUG_EXISTS');
    }
  }

  const now = new Date().toISOString();
  return tdb.transaction(() => {
    tdb.run(
      `UPDATE categories
       SET name = @name, slug = @slug, description = @description, updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id`,
      {
        id: categoryId,
        name: input.name ?? existing.name,
        slug: input.slug ?? existing.slug,
        description: input.description !== undefined ? input.description : existing.description,
        updated_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId,
      action: 'category.updated',
      resourceType: 'category',
      resourceId: categoryId,
    });

    return getCategoryById(tdb, categoryId);
  });
}

export function deleteCategory(tdb, actorUserId, categoryId) {
  getCategoryById(tdb, categoryId);
  const inUse = tdb.get(
    'SELECT id FROM products WHERE branch_id = @branch_id AND category_id = @category_id LIMIT 1',
    { category_id: categoryId }
  );
  if (inUse) {
    throw new ConflictError('Cannot delete category that still contains products', 'CATEGORY_IN_USE');
  }

  tdb.transaction(() => {
    tdb.run('DELETE FROM categories WHERE branch_id = @branch_id AND id = @id', { id: categoryId });
    logAudit(tdb, {
      actorUserId,
      action: 'category.deleted',
      resourceType: 'category',
      resourceId: categoryId,
    });
  });
}

export function listProducts(tdb, { pagination, categoryId, inStock, lowStock, activeOnly, q }) {
  const conditions = ['p.branch_id = @branch_id'];
  const params = {};

  if (categoryId) {
    conditions.push('p.category_id = @category_id');
    params.category_id = categoryId;
  }
  if (inStock === true) {
    conditions.push('p.stock_qty > 0');
  }
  if (lowStock === true) {
    conditions.push('p.stock_qty <= p.reorder_level');
  }
  if (activeOnly !== false) {
    conditions.push('p.is_active = 1');
  }
  if (q) {
    conditions.push('(p.name LIKE @q OR p.sku LIKE @q OR p.barcode LIKE @q)');
    params.q = `%${q}%`;
  }

  const totalRow = tdb.get(
    `SELECT COUNT(*) AS total FROM products p WHERE ${conditions.join(' AND ')}`,
    params
  );

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(p.created_at < @cursor_created_at OR (p.created_at = @cursor_created_at AND p.id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT p.*, c.name AS category_name
       FROM products p
       JOIN categories c ON c.branch_id = p.branch_id AND c.id = p.category_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows.map(formatProduct), pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT p.*, c.name AS category_name
     FROM products p
     JOIN categories c ON c.branch_id = p.branch_id AND c.id = p.category_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows.map(formatProduct), pagination, totalRow.total);
}

export function getProductById(tdb, productId) {
  const row = tdb.get(
    `SELECT p.*, c.name AS category_name
     FROM products p
     JOIN categories c ON c.branch_id = p.branch_id AND c.id = p.category_id
     WHERE p.branch_id = @branch_id AND p.id = @id`,
    { id: productId }
  );
  if (!row) throw new NotFoundError('Product');
  return formatProduct(row);
}

export function createProduct(tdb, actorUserId, input) {
  // Verify category belongs to THIS tenant (never another branch)
  const category = tdb.get(
    'SELECT id FROM categories WHERE branch_id = @branch_id AND id = @category_id',
    { category_id: input.category_id }
  );
  if (!category) {
    throw new NotFoundError('Category');
  }

  const existingSku = tdb.get('SELECT id FROM products WHERE branch_id = @branch_id AND sku = @sku', {
    sku: input.sku,
  });
  if (existingSku) {
    throw new ConflictError(`SKU '${input.sku}' already exists in this branch`, 'SKU_EXISTS');
  }

  const id = newId('prd');
  const now = new Date().toISOString();
  const initialQty = input.stock_qty ?? 0;

  return tdb.transaction(() => {
    tdb.run(
      `INSERT INTO products (
         branch_id, id, category_id, sku, barcode, name, unit,
         price_cents, cost_cents, stock_qty, reorder_level, is_active, version, created_at, updated_at
       ) VALUES (
         @branch_id, @id, @category_id, @sku, @barcode, @name, @unit,
         @price_cents, @cost_cents, @stock_qty, @reorder_level, 1, 1, @created_at, @updated_at
       )`,
      {
        id,
        category_id: input.category_id,
        sku: input.sku,
        barcode: input.barcode ?? null,
        name: input.name,
        unit: input.unit,
        price_cents: input.price_cents,
        cost_cents: input.cost_cents,
        stock_qty: initialQty,
        reorder_level: input.reorder_level ?? 10,
        created_at: now,
        updated_at: now,
      }
    );

    if (initialQty > 0) {
      tdb.run(
        `INSERT INTO inventory_movements (
           branch_id, id, product_id, user_id, movement_type, quantity_delta, balance_after, reference_id, note, created_at
         ) VALUES (
           @branch_id, @id, @product_id, @user_id, 'restock', @quantity_delta, @balance_after, NULL, @note, @created_at
         )`,
        {
          id: newId('mov'),
          product_id: id,
          user_id: actorUserId,
          quantity_delta: initialQty,
          balance_after: initialQty,
          note: 'Initial stock on product creation',
          created_at: now,
        }
      );
    }

    logAudit(tdb, {
      actorUserId,
      action: 'product.created',
      resourceType: 'product',
      resourceId: id,
      metadata: { sku: input.sku, price_cents: input.price_cents },
    });

    return getProductById(tdb, id);
  });
}

export function updateProduct(tdb, actorUserId, productId, input) {
  const existing = getProductById(tdb, productId);

  if (input.version !== undefined && input.version !== existing.version) {
    throw new ConflictError(
      `Product version conflict: expected ${existing.version}, received ${input.version}`,
      'VERSION_CONFLICT'
    );
  }

  if (input.category_id && input.category_id !== existing.category_id) {
    const category = tdb.get(
      'SELECT id FROM categories WHERE branch_id = @branch_id AND id = @category_id',
      { category_id: input.category_id }
    );
    if (!category) throw new NotFoundError('Category');
  }

  if (input.sku && input.sku !== existing.sku) {
    const clash = tdb.get('SELECT id FROM products WHERE branch_id = @branch_id AND sku = @sku', {
      sku: input.sku,
    });
    if (clash) {
      throw new ConflictError(`SKU '${input.sku}' already exists in this branch`, 'SKU_EXISTS');
    }
  }

  const now = new Date().toISOString();
  return tdb.transaction(() => {
    const res = tdb.run(
      `UPDATE products
       SET category_id = @category_id,
           sku = @sku,
           barcode = @barcode,
           name = @name,
           unit = @unit,
           price_cents = @price_cents,
           cost_cents = @cost_cents,
           reorder_level = @reorder_level,
           is_active = @is_active,
           version = version + 1,
           updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id AND version = @expected_version`,
      {
        id: productId,
        category_id: input.category_id ?? existing.category_id,
        sku: input.sku ?? existing.sku,
        barcode: input.barcode !== undefined ? input.barcode : existing.barcode,
        name: input.name ?? existing.name,
        unit: input.unit ?? existing.unit,
        price_cents: input.price_cents ?? existing.price_cents,
        cost_cents: input.cost_cents ?? existing.cost_cents,
        reorder_level: input.reorder_level ?? existing.reorder_level,
        is_active: input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active ? 1 : 0,
        updated_at: now,
        expected_version: existing.version,
      }
    );

    if (res.changes === 0) {
      throw new ConflictError('Concurrent product modification detected; retry with latest version', 'VERSION_CONFLICT');
    }

    logAudit(tdb, {
      actorUserId,
      action: 'product.updated',
      resourceType: 'product',
      resourceId: productId,
    });

    return getProductById(tdb, productId);
  });
}

export function deactivateProduct(tdb, actorUserId, productId) {
  getProductById(tdb, productId);
  const now = new Date().toISOString();
  tdb.transaction(() => {
    tdb.run(
      `UPDATE products
       SET is_active = 0, version = version + 1, updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id`,
      { id: productId, updated_at: now }
    );
    logAudit(tdb, {
      actorUserId,
      action: 'product.deactivated',
      resourceType: 'product',
      resourceId: productId,
    });
  });
}

export function recordStockMovement(tdb, actorUserId, productId, input) {
  if (input.movement_type === 'restock' && input.quantity_delta <= 0) {
    throw new ValidationError('Restock movement must have a positive quantity_delta', [
      { field: 'quantity_delta', message: 'Must be > 0 for restock' },
    ]);
  }
  if (input.movement_type === 'spoilage' && input.quantity_delta >= 0) {
    throw new ValidationError('Spoilage movement must have a negative quantity_delta', [
      { field: 'quantity_delta', message: 'Must be < 0 for spoilage' },
    ]);
  }

  return tdb.transaction(() => {
    const product = tdb.get(
      'SELECT id, stock_qty, version FROM products WHERE branch_id = @branch_id AND id = @id',
      { id: productId }
    );
    if (!product) throw new NotFoundError('Product');

    const nextQty = product.stock_qty + input.quantity_delta;
    if (nextQty < 0) {
      throw new ConflictError(
        `Insufficient stock: current ${product.stock_qty}, delta ${input.quantity_delta}`,
        'INSUFFICIENT_STOCK'
      );
    }

    const now = new Date().toISOString();
    const res = tdb.run(
      `UPDATE products
       SET stock_qty = stock_qty + @delta, version = version + 1, updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id AND (stock_qty + @delta) >= 0`,
      {
        id: productId,
        delta: input.quantity_delta,
        updated_at: now,
      }
    );
    if (res.changes === 0) {
      throw new ConflictError('Insufficient stock due to concurrent update', 'INSUFFICIENT_STOCK');
    }

    const movId = newId('mov');
    tdb.run(
      `INSERT INTO inventory_movements (
         branch_id, id, product_id, user_id, movement_type, quantity_delta, balance_after, reference_id, note, created_at
       ) VALUES (
         @branch_id, @id, @product_id, @user_id, @movement_type, @quantity_delta, @balance_after, @reference_id, @note, @created_at
       )`,
      {
        id: movId,
        product_id: productId,
        user_id: actorUserId,
        movement_type: input.movement_type,
        quantity_delta: input.quantity_delta,
        balance_after: nextQty,
        reference_id: input.reference_id ?? null,
        note: input.note ?? null,
        created_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId,
      action: 'inventory.movement',
      resourceType: 'product',
      resourceId: productId,
      metadata: {
        movement_id: movId,
        movement_type: input.movement_type,
        quantity_delta: input.quantity_delta,
        balance_after: nextQty,
      },
    });

    return {
      movement: tdb.get(
        'SELECT * FROM inventory_movements WHERE branch_id = @branch_id AND id = @id',
        { id: movId }
      ),
      product: getProductById(tdb, productId),
    };
  });
}

export function listStockMovements(tdb, productId, { pagination }) {
  getProductById(tdb, productId);
  const conditions = ['branch_id = @branch_id', 'product_id = @product_id'];
  const params = { product_id: productId };

  const totalRow = tdb.get(
    `SELECT COUNT(*) AS total FROM inventory_movements WHERE ${conditions.join(' AND ')}`,
    params
  );

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(created_at < @cursor_created_at OR (created_at = @cursor_created_at AND id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT * FROM inventory_movements
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows, pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT * FROM inventory_movements
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC, id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows, pagination, totalRow.total);
}

function formatProduct(row) {
  return {
    ...row,
    is_active: Boolean(row.is_active),
    low_stock: row.stock_qty <= row.reorder_level,
  };
}
