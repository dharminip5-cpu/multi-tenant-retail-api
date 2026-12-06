import { ConflictError, NotFoundError, ValidationError } from '../errors.js';
import { newId } from '../security/crypto.js';
import { buildPaginatedResult } from '../utils/pagination.js';
import { logAudit } from './auditRepo.js';

export function listOrders(tdb, { pagination, status }) {
  const conditions = ['o.branch_id = @branch_id'];
  const params = {};

  if (status) {
    conditions.push('o.status = @status');
    params.status = status;
  }

  const totalRow = tdb.get(`SELECT COUNT(*) AS total FROM orders o WHERE ${conditions.join(' AND ')}`, params);

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(o.created_at < @cursor_created_at OR (o.created_at = @cursor_created_at AND o.id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT o.*, u.full_name AS cashier_name
       FROM orders o
       JOIN users u ON u.branch_id = o.branch_id AND u.id = o.cashier_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows, pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT o.*, u.full_name AS cashier_name
     FROM orders o
     JOIN users u ON u.branch_id = o.branch_id AND u.id = o.cashier_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows, pagination, totalRow.total);
}

export function getOrderById(tdb, orderId) {
  const order = tdb.get(
    `SELECT o.*, u.full_name AS cashier_name
     FROM orders o
     JOIN users u ON u.branch_id = o.branch_id AND u.id = o.cashier_id
     WHERE o.branch_id = @branch_id AND o.id = @id`,
    { id: orderId }
  );
  if (!order) throw new NotFoundError('Order');

  const items = tdb.all(
    `SELECT oi.*, p.sku, p.name AS product_name, p.unit
     FROM order_items oi
     JOIN products p ON p.branch_id = oi.branch_id AND p.id = oi.product_id
     WHERE oi.branch_id = @branch_id AND oi.order_id = @order_id
     ORDER BY oi.id ASC`,
    { order_id: orderId }
  );

  return { ...order, items };
}

export function createOrder(tdb, actorUserId, input, { idempotencyKey = null, taxBps = 500 }) {
  // Check duplicate product_ids in request items to keep stock decrements deterministic
  const seen = new Set();
  for (const item of input.items) {
    if (seen.has(item.product_id)) {
      throw new ValidationError('Duplicate product_id in order items; combine quantities instead', [
        { field: 'items', message: `Duplicate product_id '${item.product_id}'` },
      ]);
    }
    seen.add(item.product_id);
  }

  return tdb.transaction(() => {
    if (idempotencyKey) {
      const existing = tdb.get(
        'SELECT id FROM orders WHERE branch_id = @branch_id AND idempotency_key = @idempotency_key',
        { idempotency_key: idempotencyKey }
      );
      if (existing) {
        return { order: getOrderById(tdb, existing.id), idempotentReplay: true };
      }
    }

    const now = new Date().toISOString();
    const orderId = newId('ord');
    const orderNumber = `ORD-${now.slice(0, 10).replace(/-/g, '')}-${orderId.slice(-6).toUpperCase()}`;

    let subtotalCents = 0;
    const preparedItems = [];

    for (const item of input.items) {
      const product = tdb.get(
        `SELECT id, sku, name, price_cents, stock_qty, is_active
         FROM products
         WHERE branch_id = @branch_id AND id = @id`,
        { id: item.product_id }
      );
      if (!product || !product.is_active) {
        throw new NotFoundError(`Product '${item.product_id}'`);
      }

      const updateRes = tdb.run(
        `UPDATE products
         SET stock_qty = stock_qty - @qty, version = version + 1, updated_at = @updated_at
         WHERE branch_id = @branch_id AND id = @id AND is_active = 1 AND stock_qty >= @qty`,
        {
          id: product.id,
          qty: item.quantity,
          updated_at: now,
        }
      );

      if (updateRes.changes === 0) {
        throw new ConflictError(
          `Insufficient stock for SKU '${product.sku}' (available: ${product.stock_qty}, requested: ${item.quantity})`,
          'INSUFFICIENT_STOCK'
        );
      }

      const balanceAfter = product.stock_qty - item.quantity;
      const lineTotalCents = product.price_cents * item.quantity;
      subtotalCents += lineTotalCents;

      preparedItems.push({
        id: newId('oit'),
        product_id: product.id,
        quantity: item.quantity,
        unit_price_cents: product.price_cents,
        line_total_cents: lineTotalCents,
        balance_after: balanceAfter,
      });
    }

    const taxCents = Math.round((subtotalCents * taxBps) / 10000);
    const totalCents = subtotalCents + taxCents;

    tdb.run(
      `INSERT INTO orders (
         branch_id, id, cashier_id, order_number, status,
         subtotal_cents, tax_cents, total_cents, payment_method, idempotency_key, created_at, updated_at
       ) VALUES (
         @branch_id, @id, @cashier_id, @order_number, 'completed',
         @subtotal_cents, @tax_cents, @total_cents, @payment_method, @idempotency_key, @created_at, @updated_at
       )`,
      {
        id: orderId,
        cashier_id: actorUserId,
        order_number: orderNumber,
        subtotal_cents: subtotalCents,
        tax_cents: taxCents,
        total_cents: totalCents,
        payment_method: input.payment_method,
        idempotency_key: idempotencyKey,
        created_at: now,
        updated_at: now,
      }
    );

    for (const item of preparedItems) {
      tdb.run(
        `INSERT INTO order_items (branch_id, id, order_id, product_id, quantity, unit_price_cents, line_total_cents)
         VALUES (@branch_id, @id, @order_id, @product_id, @quantity, @unit_price_cents, @line_total_cents)`,
        {
          id: item.id,
          order_id: orderId,
          product_id: item.product_id,
          quantity: item.quantity,
          unit_price_cents: item.unit_price_cents,
          line_total_cents: item.line_total_cents,
        }
      );

      tdb.run(
        `INSERT INTO inventory_movements (
           branch_id, id, product_id, user_id, movement_type, quantity_delta, balance_after, reference_id, note, created_at
         ) VALUES (
           @branch_id, @id, @product_id, @user_id, 'sale', @quantity_delta, @balance_after, @reference_id, @note, @created_at
         )`,
        {
          id: newId('mov'),
          product_id: item.product_id,
          user_id: actorUserId,
          quantity_delta: -item.quantity,
          balance_after: item.balance_after,
          reference_id: orderId,
          note: `POS order ${orderNumber}`,
          created_at: now,
        }
      );
    }

    logAudit(tdb, {
      actorUserId,
      action: 'order.completed',
      resourceType: 'order',
      resourceId: orderId,
      metadata: { order_number: orderNumber, total_cents: totalCents, item_count: preparedItems.length },
    });

    return { order: getOrderById(tdb, orderId), idempotentReplay: false };
  });
}

export function refundOrder(tdb, actorUserId, orderId, reason = 'Customer refund') {
  return tdb.transaction(() => {
    const order = getOrderById(tdb, orderId);
    if (order.status !== 'completed') {
      throw new ConflictError(`Order '${order.order_number}' is already '${order.status}'`, 'ORDER_NOT_REFUNDABLE');
    }

    const now = new Date().toISOString();
    tdb.run(
      `UPDATE orders
       SET status = 'refunded', updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id`,
      { id: orderId, updated_at: now }
    );

    for (const item of order.items) {
      tdb.run(
        `UPDATE products
         SET stock_qty = stock_qty + @qty, version = version + 1, updated_at = @updated_at
         WHERE branch_id = @branch_id AND id = @id`,
        { id: item.product_id, qty: item.quantity, updated_at: now }
      );

      const updatedProduct = tdb.get(
        'SELECT stock_qty FROM products WHERE branch_id = @branch_id AND id = @id',
        { id: item.product_id }
      );

      tdb.run(
        `INSERT INTO inventory_movements (
           branch_id, id, product_id, user_id, movement_type, quantity_delta, balance_after, reference_id, note, created_at
         ) VALUES (
           @branch_id, @id, @product_id, @user_id, 'return', @quantity_delta, @balance_after, @reference_id, @note, @created_at
         )`,
        {
          id: newId('mov'),
          product_id: item.product_id,
          user_id: actorUserId,
          quantity_delta: item.quantity,
          balance_after: updatedProduct.stock_qty,
          reference_id: orderId,
          note: `Refund ${order.order_number}: ${reason}`,
          created_at: now,
        }
      );
    }

    logAudit(tdb, {
      actorUserId,
      action: 'order.refunded',
      resourceType: 'order',
      resourceId: orderId,
      metadata: { order_number: order.order_number, reason },
    });

    return getOrderById(tdb, orderId);
  });
}
