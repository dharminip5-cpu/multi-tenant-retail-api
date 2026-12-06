import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../config.js';
import { openDatabase } from './connection.js';

/**
 * Runs all pending *.sql migrations in lexical order and verifies checksums
 * of already-applied migrations.
 */
export function runMigrations(db, migrationsDir) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const getMigration = db.prepare('SELECT version, checksum FROM schema_migrations WHERE version = ?');
  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, checksum, applied_at) VALUES (?, ?, ?)'
  );

  const applied = [];

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    const existing = getMigration.get(file);

    if (existing) {
      if (existing.checksum !== checksum) {
        throw new Error(`Migration checksum mismatch for ${file}: expected ${existing.checksum}, got ${checksum}`);
      }
      continue;
    }

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(sql);
      insertMigration.run(file, checksum, new Date().toISOString());
      db.exec('COMMIT;');
      applied.push(file);
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }
  }

  return { totalFiles: files.length, applied };
}

export function getAppliedMigrations(db) {
  return db.prepare('SELECT version, checksum, applied_at FROM schema_migrations ORDER BY version ASC').all();
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const config = loadConfig();
  const db = openDatabase(config.dbPath);
  const result = runMigrations(db, config.migrationsDir);
  console.log(JSON.stringify({ status: 'ok', dbPath: config.dbPath, ...result }, null, 2));
  db.close();
}
