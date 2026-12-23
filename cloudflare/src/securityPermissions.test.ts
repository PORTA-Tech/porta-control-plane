import { describe, expect, it } from 'vitest';
import { listSecurityRolesOnD1, readPermissionsForRoleOnD1, readSecurityPermissionsMatrixOnD1 } from './securityPermissions.js';
describe('D1 security permission definitions', () => {
  it('exposes the five operator roles', () => {
    expect(listSecurityRolesOnD1().map(row => row.role)).toEqual(['admin','operator','auditor','developer','viewer']);
  });
  it('returns role permissions without exposing mutable shared arrays', () => {
    const permissions = readPermissionsForRoleOnD1('admin');
    expect(permissions).toContain('rbac.assign');
    permissions.push('unexpected');
    expect(readPermissionsForRoleOnD1('admin')).not.toContain('unexpected');
  });
  it('describes read/write/override policy for every role', () => {
    const matrix = readSecurityPermissionsMatrixOnD1();
    expect(matrix.rows.find(row => row.role === 'auditor')).toMatchObject({ read: true, write: false, override: false });
  });
});
