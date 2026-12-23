import { describe, expect, it, vi } from 'vitest';
import { assignRbacRoleOnD1, listRbacAssignmentsOnD1, resolveAssignedRoleForUserOnD1, revokeRbacRoleOnD1 } from './rbacStore.js';

function dbMock() {
  const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
  const all = vi.fn(async () => ({ success: true, results: [] }));
  const first = vi.fn<() => Promise<{ role: string } | null>>(async () => null);
  const bind = vi.fn(() => ({ run, all, first }));
  const prepare = vi.fn(() => ({ bind, run, all, first }));
  return { db: { prepare } as never, prepare, bind, run, all, first };
}

describe('D1 RBAC store', () => {
  it('writes normalized, attributable, expiring assignments', async () => {
    const mock = dbMock();
    const assignment = await assignRbacRoleOnD1(mock.db, {
      user_id: ' operator@example.com ', role: 'operator', scope: 'fleet',
      scope_id: ' global ', assigned_by: 'admin@example.com',
      expires_at: '2027-01-01T00:00:00.000Z', reason: 'incident response'
    });
    expect(assignment.user_id).toBe('operator@example.com');
    expect(assignment.scope_id).toBe('global');
    expect(assignment.expires_at).toBe('2027-01-01T00:00:00.000Z');
    expect(mock.prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO rbac_assignments'));
    expect(mock.run).toHaveBeenCalled();
  });

  it('rejects invalid expiry instead of silently creating a permanent grant', async () => {
    const mock = dbMock();
    await expect(assignRbacRoleOnD1(mock.db, {
      user_id: 'u', role: 'admin', scope: 'fleet', scope_id: '*',
      assigned_by: 'root', expires_at: 'not-a-date'
    })).rejects.toThrow('Invalid RBAC expiry');
  });

  it('lists active or all assignments using an expiry boundary', async () => {
    const mock = dbMock();
    await listRbacAssignmentsOnD1(mock.db);
    expect(mock.prepare).toHaveBeenCalledWith(expect.stringContaining('expires_at > ?'));
    await listRbacAssignmentsOnD1(mock.db, true);
    expect(mock.prepare).toHaveBeenCalledWith(expect.stringContaining('ORDER BY assigned_at DESC'));
  });

  it('revokes exact scoped assignments and returns affected row count', async () => {
    const mock = dbMock();
    await expect(revokeRbacRoleOnD1(mock.db, {
      user_id: 'u', role: 'viewer', scope: 'agent', scope_id: 'device-1'
    })).resolves.toBe(1);
    expect(mock.prepare).toHaveBeenCalledWith(expect.stringContaining('DELETE FROM rbac_assignments'));
  });

  it('uses latest active fleet assignment and otherwise falls back to account role', async () => {
    const mock = dbMock();
    mock.first.mockResolvedValue({ role: 'auditor' });
    await expect(resolveAssignedRoleForUserOnD1(mock.db, 'u', 'viewer')).resolves.toBe('auditor');
    mock.first.mockResolvedValue(null);
    await expect(resolveAssignedRoleForUserOnD1(mock.db, 'u', 'viewer')).resolves.toBe('viewer');
  });
});
