import crypto from 'node:crypto';
import { UnauthorizedError } from '../errors.js';

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(JSON.stringify(input), 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecodeJson(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

export function signJwt(claims, secret, expiresInSec = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    ...claims,
    iat: now,
    exp: now + expiresInSec,
    jti: crypto.randomUUID(),
  };

  const encodedHeader = base64UrlEncode(header);
  const encodedPayload = base64UrlEncode(payload);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto.createHmac('sha256', secret).update(signingInput).digest('base64url');
  return {
    token: `${signingInput}.${signature}`,
    expiresIn: expiresInSec,
    expiresAt: new Date((now + expiresInSec) * 1000).toISOString(),
  };
}

export function verifyJwt(token, secret) {
  if (!token || typeof token !== 'string') {
    throw new UnauthorizedError('Missing bearer token');
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new UnauthorizedError('Invalid JWT format');
  }

  const [encodedHeader, encodedPayload, encodedSig] = parts;
  let header;
  let payload;
  try {
    header = base64UrlDecodeJson(encodedHeader);
    payload = base64UrlDecodeJson(encodedPayload);
  } catch {
    throw new UnauthorizedError('Malformed JWT encoding');
  }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') {
    throw new UnauthorizedError('Unsupported JWT algorithm or type');
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest();
  const actualSig = Buffer.from(encodedSig, 'base64url');

  if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
    throw new UnauthorizedError('Invalid JWT signature');
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    throw new UnauthorizedError('JWT token has expired');
  }

  if (!payload.sub || !payload.branch_id || !payload.role) {
    throw new UnauthorizedError('JWT missing required tenant or identity claims');
  }

  return payload;
}
