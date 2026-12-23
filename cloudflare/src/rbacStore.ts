import type { D1Database } from './sentReports.js';

export type RbacRole = 'admin' | 'operator' | 'auditor' | 'developer' | 'viewer';
export type RbacScope = 'fleet' | 'agent';
export interface RbacAssignmentRecord {
  assignment_id: string;
  user_id: string;
  role: RbacRole;
  scope: RbacScope;
  scope_id: string;
  assigned_at: string;
  assigned_by: string;
  expires_at?: string;
  reason?: string;
}
export interface RbacAssignmentInput {
  user_id: string; role: RbacRole; scope: RbacScope; scope_id: string;
  assigned_by: string; reason?: string; expires_at?: string;
}
const roles = new Set<RbacRole>(['admin','operator','auditor','developer','viewer']);
const scopes = new Set<RbacScope>(['fleet','agent']);
const columns = 'assignment_id, user_id, role, scope, scope_id, assigned_at, assigned_by, expires_at, reason';

function normalize(input: RbacAssignmentInput): Omit<RbacAssignmentRecord, 'assignment_id'> {
  const userId = input.user_id.trim();
  const scopeId = input.scope_id.trim();
  const assignedBy = input.assigned_by.trim();
  if (!userId || !scopeId || !assignedBy || !roles.has(input.role) || !scopes.has(input.scope)) {
    throw new Error('Invalid RBAC assignment');
  }
  let expiresAt: string | undefined;
  if (input.expires_at?.trim()) {
    const parsed = Date.parse(input.expires_at);
    if (!Number.isFinite(parsed)) throw new Error('Invalid RBAC expiry');
    expiresAt = new Date(parsed).toISOString();
  }
  return {
    user_id: userId, role: input.role, scope: input.scope, scope_id: scopeId,
    assigned_at: new Date().toISOString(), assigned_by: assignedBy,
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ...(input.reason?.trim() ? { reason: input.reason.trim() } : {})
  };
}

export async function listRbacAssignmentsOnD1(db: D1Database, includeExpired = false): Promise<RbacAssignmentRecord[]> {
  const query = includeExpired
    ? `SELECT ${columns} FROM rbac_assignments ORDER BY assigned_at DESC`
    : `SELECT ${columns} FROM rbac_assignments WHERE expires_at IS NULL OR expires_at > ? ORDER BY assigned_at DESC`;
  const result = includeExpired
    ? await db.prepare(query).all<RbacAssignmentRecord>()
    : await db.prepare(query).bind(new Date().toISOString()).all<RbacAssignmentRecord>();
  return result.results ?? [];
}

export async function assignRbacRoleOnD1(db: D1Database, input: RbacAssignmentInput): Promise<RbacAssignmentRecord> {
  const row = normalize(input);
  const assignment: RbacAssignmentRecord = { assignment_id: crypto.randomUUID(), ...row };
  await db.prepare(`INSERT INTO rbac_assignments (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(assignment.assignment_id, assignment.user_id, assignment.role, assignment.scope,
      assignment.scope_id, assignment.assigned_at, assignment.assigned_by,
      assignment.expires_at ?? null, assignment.reason ?? null).run();
  return assignment;
}

export async function revokeRbacRoleOnD1(db: D1Database, input: Pick<RbacAssignmentInput, 'user_id'|'role'|'scope'|'scope_id'>): Promise<number> {
  if (!input.user_id.trim() || !input.scope_id.trim() || !roles.has(input.role) || !scopes.has(input.scope)) {
    throw new Error('Invalid RBAC revocation');
  }
  const result = await db.prepare(`DELETE FROM rbac_assignments WHERE LOWER(user_id) = LOWER(?) AND role = ? AND scope = ? AND scope_id = ?`)
    .bind(input.user_id.trim(), input.role, input.scope, input.scope_id.trim()).run();
  return result.meta?.changes ?? 0;
}

export async function resolveAssignedRoleForUserOnD1(
  db: D1Database, userId: string, fallbackRole: RbacRole | 'agent'
): Promise<RbacRole | 'agent'> {
  const row = await db.prepare(`SELECT role FROM rbac_assignments
    WHERE LOWER(user_id) = LOWER(?) AND scope = 'fleet'
      AND (expires_at IS NULL OR expires_at > ?)
    ORDER BY assigned_at DESC LIMIT 1`)
    .bind(userId.trim(), new Date().toISOString()).first<{ role: RbacRole }>();
  return row?.role ?? fallbackRole;
}
