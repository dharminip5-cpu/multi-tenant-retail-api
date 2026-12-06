import { ForbiddenError } from '../errors.js';

export const ROLES = ['branch_admin', 'inventory_manager', 'cashier', 'viewer'];

export const ROLE_PERMISSIONS = Object.freeze({
  branch_admin: Object.freeze([
    'branch:read',
    'users:read',
    'users:write',
    'categories:read',
    'categories:write',
    'categories:delete',
    'products:read',
    'products:write',
    'products:delete',
    'inventory:write',
    'orders:read',
    'orders:write',
    'orders:refund',
    'audit:read',
  ]),
  inventory_manager: Object.freeze([
    'branch:read',
    'users:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'inventory:write',
    'orders:read',
  ]),
  cashier: Object.freeze([
    'branch:read',
    'categories:read',
    'products:read',
    'orders:read',
    'orders:write',
  ]),
  viewer: Object.freeze([
    'branch:read',
    'categories:read',
    'products:read',
    'orders:read',
  ]),
});

export function getPermissionsForRole(role) {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function hasPermission(role, permission) {
  return getPermissionsForRole(role).includes(permission);
}

export function requirePermission(auth, permission) {
  if (!auth || !hasPermission(auth.role, permission)) {
    throw new ForbiddenError(`Role '${auth?.role ?? 'unknown'}' lacks required permission '${permission}'`);
  }
}
