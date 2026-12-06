import { ConflictError } from '../errors.js';
import { hashPassword, newId } from '../security/crypto.js';
import { forTenant } from '../db/tenantDb.js';
import { logAudit } from './auditRepo.js';

export function registerBranchWithAdmin(db, input) {
  const existingBranch = db.prepare('SELECT id FROM branches WHERE code = ?').get(input.branch_code);
  if (existingBranch) {
    throw new ConflictError(`Branch code '${input.branch_code}' is already registered`, 'BRANCH_CODE_EXISTS');
  }

  const now = new Date().toISOString();
  const branchId = newId('br');
  const userId = newId('usr');
  const passwordHash = hashPassword(input.admin_password);

  db.exec('BEGIN IMMEDIATE;');
  try {
    db.prepare(
      `INSERT INTO branches (id, code, name, address, timezone, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`
    ).run(branchId, input.branch_code, input.branch_name, input.address, input.timezone ?? 'UTC', now, now);

    const tdb = forTenant(db, branchId);
    tdb.run(
      `INSERT INTO users (branch_id, id, email, full_name, role, password_hash, is_active, created_at, updated_at)
       VALUES (@branch_id, @id, @email, @full_name, 'branch_admin', @password_hash, 1, @created_at, @updated_at)`,
      {
        id: userId,
        email: input.admin_email.toLowerCase(),
        full_name: input.admin_name,
        password_hash: passwordHash,
        created_at: now,
        updated_at: now,
      }
    );

    logAudit(tdb, {
      actorUserId: userId,
      action: 'branch.registered',
      resourceType: 'branch',
      resourceId: branchId,
      metadata: { branch_code: input.branch_code },
    });

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  }

  const branch = {
    ...db
      .prepare('SELECT id, code, name, address, timezone, status, created_at, updated_at FROM branches WHERE id = ?')
      .get(branchId),
  };
  const userRow = db
    .prepare('SELECT id, branch_id, email, full_name, role, is_active, created_at FROM users WHERE id = ?')
    .get(userId);
  return {
    branch,
    user: { ...userRow, is_active: Boolean(userRow.is_active) },
  };
}

export function findBranchByCode(db, code) {
  const row = db
    .prepare('SELECT id, code, name, address, timezone, status, created_at, updated_at FROM branches WHERE code = ?')
    .get(code);
  return row ? { ...row } : undefined;
}

export function getBranchById(db, branchId) {
  const row = db
    .prepare('SELECT id, code, name, address, timezone, status, created_at, updated_at FROM branches WHERE id = ?')
    .get(branchId);
  return row ? { ...row } : undefined;
}

export function findUserForLogin(tdb, email) {
  return tdb.get(
    `SELECT id, branch_id, email, full_name, role, password_hash, is_active, created_at
     FROM users
     WHERE branch_id = @branch_id AND email = @email`,
    { email: email.toLowerCase() }
  );
}
