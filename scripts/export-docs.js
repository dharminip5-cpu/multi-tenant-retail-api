import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildOpenApiSpec } from '../src/docs/openapi.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const docsDir = path.join(rootDir, 'docs');
fs.mkdirSync(docsDir, { recursive: true });

const spec = buildOpenApiSpec('http://127.0.0.1:3000');
fs.writeFileSync(path.join(docsDir, 'openapi.json'), JSON.stringify(spec, null, 2) + '\n', 'utf8');

// Build a Postman v2.1 collection from the OpenAPI paths
const itemGroups = new Map();
for (const [routePath, methods] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(methods)) {
    const tag = op.tags?.[0] ?? 'General';
    if (!itemGroups.has(tag)) itemGroups.set(tag, []);
    const postmanPath = routePath.replace(/\{([^}]+)\}/g, ':$1').split('/').filter(Boolean);
    const reqDef = {
      name: `${method.toUpperCase()} ${routePath} — ${op.summary ?? ''}`,
      request: {
        method: method.toUpperCase(),
        header: [
          ...(op.security ? [{ key: 'Authorization', value: 'Bearer {{access_token}}' }] : []),
          ...(op.requestBody ? [{ key: 'Content-Type', value: 'application/json' }] : []),
        ],
        url: {
          raw: `{{base_url}}${routePath.replace(/\{([^}]+)\}/g, ':$1')}`,
          host: ['{{base_url}}'],
          path: postmanPath,
        },
      },
    };
    if (op.requestBody) {
      const schema = op.requestBody.content?.['application/json']?.schema;
      const sample = {};
      if (schema?.properties) {
        for (const [k, v] of Object.entries(schema.properties)) {
          sample[k] = v.example ?? (v.type === 'integer' ? 1 : v.type === 'boolean' ? true : v.type === 'array' ? [] : '');
        }
      }
      reqDef.request.body = { mode: 'raw', raw: JSON.stringify(sample, null, 2) };
    }
    itemGroups.get(tag).push(reqDef);
  }
}

const postmanCollection = {
  info: {
    name: spec.info.title,
    schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    description: spec.info.description,
  },
  variable: [
    { key: 'base_url', value: 'http://127.0.0.1:3000' },
    { key: 'access_token', value: '' },
  ],
  item: Array.from(itemGroups.entries()).map(([name, items]) => ({ name, item: items })),
};

fs.writeFileSync(
  path.join(docsDir, 'postman_collection.json'),
  JSON.stringify(postmanCollection, null, 2) + '\n',
  'utf8'
);

console.log('Exported docs/openapi.json and docs/postman_collection.json');
