import { AppError } from '../errors.js';

/**
 * Verifies at runtime that every SQL statement executed inside a tenant context
 * explicitly filters or writes `branch_id = @branch_id` (or `@branch_id` in INSERT),
 * preventing accidental cross-tenant leaks.
 */
export function assertTenantScopedSql(sql) {
  const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase();

  if (normalized.startsWith('insert into')) {
    const hasBranchColumn = /\(\s*[^)]*\bbranch_id\b[^)]*\)\s*values\s*\([^)]*@branch_id[^)]*\)/i.test(normalized);
    if (!hasBranchColumn) {
      throw new AppError(500, 'TENANT_ISOLATION_VIOLATION', 'INSERT query missing branch_id / @branch_id binding');
    }
    return;
  }

  if (normalized.startsWith('select') || normalized.startsWith('update') || normalized.startsWith('delete')) {
    const hasWhereBranch = /\bwhere\b[\s\S]*\b([a-z_]+\.)?branch_id\s*=\s*@branch_id\b/i.test(normalized);
    if (!hasWhereBranch) {
      throw new AppError(
        500,
        'TENANT_ISOLATION_VIOLATION',
        'Query missing mandatory WHERE branch_id = @branch_id predicate'
      );
    }
    return;
  }

  throw new AppError(500, 'TENANT_ISOLATION_VIOLATION', 'Unsupported SQL operation in TenantScopedDB');
}

function toPlain(row) {
  return row ? { ...row } : undefined;
}

/**
 * Tenant-bound repository accessor. Every query enforces @branch_id in SQL
 * and forcibly binds branch_id = this.branchId.
 */
export class TenantScopedDB {
  constructor(db, branchId) {
    if (!branchId || typeof branchId !== 'string') {
      throw new AppError(500, 'TENANT_ISOLATION_VIOLATION', 'TenantScopedDB requires a valid branchId');
    }
    this.db = db;
    this.branchId = branchId;
  }

  #bind(params) {
    return { ...(params ?? {}), branch_id: this.branchId };
  }

  get(sql, params = {}) {
    assertTenantScopedSql(sql);
    return toPlain(this.db.prepare(sql).get(this.#bind(params)));
  }

  all(sql, params = {}) {
    assertTenantScopedSql(sql);
    return this.db.prepare(sql).all(this.#bind(params)).map(toPlain);
  }

  run(sql, params = {}) {
    assertTenantScopedSql(sql);
    return this.db.prepare(sql).run(this.#bind(params));
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback error if transaction already aborted
      }
      throw err;
    }
  }
}

export function forTenant(db, branchId) {
  return new TenantScopedDB(db, branchId);
}
