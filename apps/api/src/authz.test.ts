import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthError, requirePermission, rolePermissions, type AuthPrincipal } from './auth.js';

const principal = (permissions: AuthPrincipal['permissions']): AuthPrincipal => ({
  userId: 'user-test',
  organizationId: 'org-test',
  roles: ['analyst'],
  permissions,
  claims: {}
});

test('requirePermission allows an explicitly granted permission', () => {
  assert.doesNotThrow(() => requirePermission(principal(['lead:read']), 'lead:read'));
});

test('requirePermission rejects missing permissions with 403', () => {
  assert.throws(
    () => requirePermission(principal(['lead:read']), 'lead:write'),
    (error: unknown) => error instanceof AuthError && error.status === 403,
  );
});

test('tenant identity is represented separately from permissions', () => {
  const value = principal(['lead:read']);
  assert.equal(value.organizationId, 'org-test');
  assert.deepEqual(value.permissions, ['lead:read']);
});

test('viewer membership grants read-only permissions', () => {
  const { rolePermissions } = requireRolePermissions();
  assert.deepEqual(rolePermissions.viewer, ['lead:read', 'opportunity:read', 'campaign:read']);
});

test('operator membership grants operational writes but not administration', () => {
  const { rolePermissions } = requireRolePermissions();
  assert.ok(rolePermissions.operator.includes('lead:write'));
  assert.ok(rolePermissions.operator.includes('opportunity:write'));
  assert.ok(!rolePermissions.operator.includes('security:manage'));
  assert.ok(!rolePermissions.operator.includes('billing:manage'));
});

test('analyst membership cannot mutate CRM records', () => {
  const { rolePermissions } = requireRolePermissions();
  assert.ok(rolePermissions.analyst.includes('ai:run'));
  assert.ok(!rolePermissions.analyst.includes('lead:write'));
  assert.ok(!rolePermissions.analyst.includes('opportunity:write'));
});

function requireRolePermissions() { return { rolePermissions }; }
