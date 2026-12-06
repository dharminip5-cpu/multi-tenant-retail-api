import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

export function loadConfig(overrides = {}) {
  return {
    port: Number(overrides.port ?? process.env.PORT ?? 3000),
    host: overrides.host ?? process.env.HOST ?? '127.0.0.1',
    dbPath: overrides.dbPath ?? process.env.DB_PATH ?? path.join(ROOT_DIR, 'data', 'retail.db'),
    migrationsDir: overrides.migrationsDir ?? path.join(ROOT_DIR, 'migrations'),
    jwtSecret: overrides.jwtSecret ?? process.env.JWT_SECRET ?? 'dev-only-change-in-production-supermarket-secret-key-2026',
    jwtExpiresInSec: Number(overrides.jwtExpiresInSec ?? process.env.JWT_EXPIRES_IN_SEC ?? 3600),
    rateLimitPerMin: Number(overrides.rateLimitPerMin ?? process.env.RATE_LIMIT_PER_MIN ?? 600),
    defaultTaxBps: Number(overrides.defaultTaxBps ?? process.env.DEFAULT_TAX_BPS ?? 500), // 5.00%
    maxPageSize: Number(overrides.maxPageSize ?? 100),
    defaultPageSize: Number(overrides.defaultPageSize ?? 20),
  };
}
