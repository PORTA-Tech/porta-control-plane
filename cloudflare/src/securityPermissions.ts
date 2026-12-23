export type SecurityRole = 'admin' | 'operator' | 'auditor' | 'developer' | 'viewer';
interface RoleDefinition {
  role: SecurityRole;
  description: string;
  read: boolean;
  write: boolean;
  override: boolean;
  sensitive_actions: string[];
  permissions: string[];
}
const definitions: RoleDefinition[] = [
  { role: 'admin', description: 'Full access, including RBAC assignment and high-impact operations.', read: true, write: true, override: true,
    sensitive_actions: ['rollout.promote','rollout.halt','rollout.rollback','policy.deploy','config.submit','rbac.assign','rbac.revoke'],
    permissions: ['read','write','override','rbac.assign','rbac.revoke','policy.deploy','rollout.promote','rollout.halt','rollout.rollback'] },
  { role: 'operator', description: 'Operational mutations except RBAC assignment and admin-only controls.', read: true, write: true, override: false,
    sensitive_actions: ['rollout.promote','rollout.halt','rollout.rollback','policy.deploy','config.submit'],
    permissions: ['read','write','policy.deploy','rollout.promote','rollout.halt','rollout.rollback'] },
  { role: 'auditor', description: 'Read-only access for security and trace verification.', read: true, write: false, override: false,
    sensitive_actions: [], permissions: ['read','audit.read','trace.verify'] },
  { role: 'developer', description: 'Read-only diagnostics access.', read: true, write: false, override: false,
    sensitive_actions: [], permissions: ['read'] },
  { role: 'viewer', description: 'Basic read-only access.', read: true, write: false, override: false,
    sensitive_actions: [], permissions: ['read'] }
];
export function listSecurityRolesOnD1() {
  return definitions.map(({ role, description, sensitive_actions }) => ({ role, description, sensitive_actions: [...sensitive_actions] }));
}
export function readSecurityPermissionsMatrixOnD1() {
  return { rows: definitions.map(({ role, read, write, override, sensitive_actions }) =>
    ({ role, read, write, override, sensitive_actions: [...sensitive_actions] })),
    source: 'control_plane_rbac', updated_at_utc: new Date().toISOString() };
}
export function readPermissionsForRoleOnD1(role: string): string[] {
  return [...(definitions.find(item => item.role === role)?.permissions ?? ['read'])];
}
