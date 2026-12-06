import { ValidationError } from '../errors.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CODE_RE = /^[A-Z0-9-]+$/;

export function validateBody(body, schema) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('Request body must be a JSON object', [
      { field: '$', message: 'Expected a JSON object' },
    ]);
  }

  const errors = [];
  const cleaned = {};

  for (const key of Object.keys(body)) {
    if (!(key in schema)) {
      errors.push({ field: key, message: `Unknown field '${key}' is not allowed` });
    }
  }

  for (const [field, rule] of Object.entries(schema)) {
    const raw = body[field];

    if (raw === undefined || raw === null) {
      if (rule.required) {
        errors.push({ field, message: 'Field is required' });
      }
      continue;
    }

    if (rule.type === 'string') {
      if (typeof raw !== 'string') {
        errors.push({ field, message: 'Must be a string' });
        continue;
      }
      const value = rule.trim !== false ? raw.trim() : raw;
      if (rule.minLength !== undefined && value.length < rule.minLength) {
        errors.push({ field, message: `Must be at least ${rule.minLength} characters` });
      }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        errors.push({ field, message: `Must be at most ${rule.maxLength} characters` });
      }
      if (rule.format === 'email' && !EMAIL_RE.test(value)) {
        errors.push({ field, message: 'Must be a valid email address' });
      }
      if (rule.format === 'slug' && !SLUG_RE.test(value)) {
        errors.push({ field, message: 'Must be lowercase alphanumeric with hyphens (e.g. fresh-produce)' });
      }
      if (rule.format === 'branch_code' && !CODE_RE.test(value)) {
        errors.push({ field, message: 'Must be uppercase alphanumeric with hyphens (e.g. OAK-01)' });
      }
      if (rule.enum && !rule.enum.includes(value)) {
        errors.push({ field, message: `Must be one of: ${rule.enum.join(', ')}` });
      }
      cleaned[field] = value;
      continue;
    }

    if (rule.type === 'integer') {
      if (!Number.isInteger(raw)) {
        errors.push({ field, message: 'Must be an integer' });
        continue;
      }
      if (rule.min !== undefined && raw < rule.min) {
        errors.push({ field, message: `Must be >= ${rule.min}` });
      }
      if (rule.max !== undefined && raw > rule.max) {
        errors.push({ field, message: `Must be <= ${rule.max}` });
      }
      if (rule.nonZero && raw === 0) {
        errors.push({ field, message: 'Must not be 0' });
      }
      cleaned[field] = raw;
      continue;
    }

    if (rule.type === 'boolean') {
      if (typeof raw !== 'boolean') {
        errors.push({ field, message: 'Must be a boolean' });
        continue;
      }
      cleaned[field] = raw;
      continue;
    }

    if (rule.type === 'array') {
      if (!Array.isArray(raw)) {
        errors.push({ field, message: 'Must be an array' });
        continue;
      }
      if (rule.minItems !== undefined && raw.length < rule.minItems) {
        errors.push({ field, message: `Must contain at least ${rule.minItems} item(s)` });
      }
      if (rule.maxItems !== undefined && raw.length > rule.maxItems) {
        errors.push({ field, message: `Must contain at most ${rule.maxItems} item(s)` });
      }
      if (rule.itemSchema) {
        const items = [];
        raw.forEach((item, idx) => {
          try {
            items.push(validateBody(item, rule.itemSchema));
          } catch (err) {
            if (err instanceof ValidationError) {
              for (const d of err.details) {
                errors.push({ field: `${field}[${idx}].${d.field}`, message: d.message });
              }
            } else {
              throw err;
            }
          }
        });
        cleaned[field] = items;
      } else {
        cleaned[field] = raw;
      }
    }
  }

  if (errors.length > 0) {
    throw new ValidationError('Request validation failed', errors);
  }

  return cleaned;
}
