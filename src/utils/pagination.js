import { ValidationError } from '../errors.js';

export function parsePaginationParams(searchParams, config) {
  const limitRaw = searchParams.get('limit');
  const pageRaw = searchParams.get('page');
  const cursorRaw = searchParams.get('cursor');

  if (pageRaw !== null && cursorRaw !== null) {
    throw new ValidationError('Cannot combine page and cursor pagination parameters', [
      { field: 'cursor', message: 'Use either page or cursor, not both' },
    ]);
  }

  let limit = config.defaultPageSize;
  if (limitRaw !== null) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > config.maxPageSize) {
      throw new ValidationError('Invalid pagination limit', [
        { field: 'limit', message: `Must be an integer between 1 and ${config.maxPageSize}` },
      ]);
    }
    limit = parsed;
  }

  if (cursorRaw !== null) {
    const decoded = decodeCursor(cursorRaw);
    return { mode: 'cursor', limit, cursor: decoded, page: null };
  }

  let page = 1;
  if (pageRaw !== null) {
    const parsed = Number(pageRaw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new ValidationError('Invalid page number', [
        { field: 'page', message: 'Must be an integer >= 1' },
      ]);
    }
    page = parsed;
  }

  return { mode: 'offset', limit, page, offset: (page - 1) * limit, cursor: null };
}

export function encodeCursor(row) {
  return Buffer.from(JSON.stringify({ created_at: row.created_at, id: row.id }), 'utf8').toString('base64url');
}

export function decodeCursor(token) {
  try {
    const parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.created_at !== 'string' || typeof parsed.id !== 'string') {
      throw new Error('bad cursor');
    }
    return parsed;
  } catch {
    throw new ValidationError('Invalid pagination cursor', [
      { field: 'cursor', message: 'Malformed cursor token' },
    ]);
  }
}

export function buildPaginatedResult(rows, params, total) {
  if (params.mode === 'cursor') {
    const hasNext = rows.length > params.limit;
    const data = hasNext ? rows.slice(0, params.limit) : rows;
    const nextCursor = hasNext ? encodeCursor(data[data.length - 1]) : null;
    return {
      data,
      pagination: {
        mode: 'cursor',
        limit: params.limit,
        count: data.length,
        total,
        has_next: hasNext,
        next_cursor: nextCursor,
      },
    };
  }

  const totalPages = Math.max(1, Math.ceil(total / params.limit));
  return {
    data: rows,
    pagination: {
      mode: 'offset',
      limit: params.limit,
      count: rows.length,
      total,
      page: params.page,
      total_pages: totalPages,
      has_next: params.page < totalPages,
      next_cursor: rows.length > 0 && params.page < totalPages ? encodeCursor(rows[rows.length - 1]) : null,
    },
  };
}
