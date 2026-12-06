import { ConflictError, NotFoundError } from '../errors.js';
import { hashPassword, newId } from '../security/crypto.js';
import { buildPaginatedResult } from '../utils/pagination.js';
import { logAudit } from './auditRepo.js';

export function listUsers(tdb, { pagination, role }) {
  const conditions = ['branch_id = @branch_id'];
  const params = {};

  if (role) {
    conditions.push('role = @role');
    params.role = role;
  }

  const totalRow = tdb.get(`SELECT COUNT(*) AS total FROM users WHERE ${conditions.join(' AND ')}`, params);

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(created_at < @cursor_created_at OR (created_at = @cursor_created_at AND id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT id, branch_id, email, full_name, role, is_active, created_at, updated_at
       FROM users
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows.map(formatUser), pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT id, branch_id, email, full_name, role, is_active, created_at, updated_at
     FROM users
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC, id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows.map(formatUser), pagination, totalRow.total);
}

export function getUserById(tdb, userId) {
  const row = tdb.get(
    `SELECT id, branch_id, email, full_name, role, is_active, created_at, updated_at
     FROM users
     WHERE branch_id = @branch_id AND id = @id`,
    { id: userId }
  );
  if (!row) throw new NotFoundError('User');
  return formatUser(row);
}

export function createUser(tdb, actorUserId, input) {
  const normalizedEmail = input.email.toLowerCase();
  const existing = tdb.get('SELECT id FROM users WHERE branch_id = @branch_id AND email = @email', {
    email: normalizedEmail,
  });
  if (existing) {
    throw new ConflictError(`User with email '${normalizedEmail}' already exists in this branch`, 'EMAIL_EXISTS');
  }

  const id = newId('usr');
  const now = new Date().toISOString();
  const passwordHash = hashPassword(input.password);

  return tdb.transaction(() => {
    tdb.run(
      `INSERT INTO users (branch_id, id, email, full_name, role, password_hash, is_active, created_at, updated_at)
       VALUES (@branch_id, @id, @email, @full_name, @role, @password_hash, 1, @created_at, @updated_at)`,
      {
        id,
        email: normalizedEmail,
        full_name: input.full_name,
        role: input.role,
        password_hash: passwordHash,
        created_at: now,
        updated_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId,
      action: 'user.created',
      resourceType: 'user',
      resourceId: id,
      metadata: { email: normalizedEmail, role: input.role },
    });

    return getUserById(tdb, id);
  });
}

export function updateUser(tdb, actorUserId, userId, input) {
  const existing = getUserById(tdb, userId);
  const now = new Date().toISOString();
  const nextRole = input.role ?? existing.role;
  const nextName = input.full_name ?? existing.full_name;
  const nextActive = input.is_active !== undefined ? (input.is_active ? 1 : 0) : existing.is_active ? 1 : 0;

  return tdb.transaction(() => {
    tdb.run(
      `UPDATE users
       SET full_name = @full_name, role = @role, is_active = @is_active, updated_at = @updated_at
       WHERE branch_id = @branch_id AND id = @id`,
      {
        id: userId,
        full_name: nextName,
        role: nextRole,
        is_active: nextActive,
        updated_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId,
      action: 'user.updated',
      resourceType: 'user',
      resourceId: userId,
      metadata: { role: nextRole, is_active: Boolean(nextActive) },
    });

    return getUserById(tdb, userId);
  });
}

function formatUser(row) {
  return {
    ...row,
    is_active: Boolean(row.is_active),
  };
}
