import { newId } from '../security/crypto.js';
import { buildPaginatedResult } from '../utils/pagination.js';

export function logAudit(tdb, { actorUserId = null, action, resourceType, resourceId = null, metadata = null }) {
  const id = newId('aud');
  const now = new Date().toISOString();
  tdb.run(
    `INSERT INTO audit_logs (branch_id, id, actor_user_id, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (@branch_id, @id, @actor_user_id, @action, @resource_type, @resource_id, @metadata_json, @created_at)`,
    {
      id,
      actor_user_id: actorUserId,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      metadata_json: metadata ? JSON.stringify(metadata) : null,
      created_at: now,
    }
  );
  return id;
}

export function listAuditLogs(tdb, { pagination, action }) {
  const conditions = ['branch_id = @branch_id'];
  const params = {};

  if (action) {
    conditions.push('action = @action');
    params.action = action;
  }

  const totalRow = tdb.get(
    `SELECT COUNT(*) AS total FROM audit_logs WHERE ${conditions.join(' AND ')}`,
    params
  );

  if (pagination.mode === 'cursor') {
    if (pagination.cursor) {
      conditions.push('(created_at < @cursor_created_at OR (created_at = @cursor_created_at AND id < @cursor_id))');
      params.cursor_created_at = pagination.cursor.created_at;
      params.cursor_id = pagination.cursor.id;
    }
    const rows = tdb.all(
      `SELECT id, branch_id, actor_user_id, action, resource_type, resource_id, metadata_json, created_at
       FROM audit_logs
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT @limit`,
      { ...params, limit: pagination.limit + 1 }
    );
    return buildPaginatedResult(rows.map(parseAuditRow), pagination, totalRow.total);
  }

  const rows = tdb.all(
    `SELECT id, branch_id, actor_user_id, action, resource_type, resource_id, metadata_json, created_at
     FROM audit_logs
     WHERE ${conditions.join(' AND ')}
     ORDER BY created_at DESC, id DESC
     LIMIT @limit OFFSET @offset`,
    { ...params, limit: pagination.limit, offset: pagination.offset }
  );
  return buildPaginatedResult(rows.map(parseAuditRow), pagination, totalRow.total);
}

function parseAuditRow(row) {
  const { metadata_json, ...rest } = row;
  return {
    ...rest,
    metadata: metadata_json ? JSON.parse(metadata_json) : null,
  };
}
