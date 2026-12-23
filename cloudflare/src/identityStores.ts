import type { AccountProfile, OrganizationProfile, Membership, ConsentRecord } from '@porta/api-contracts';
import type { D1Database } from './sentReports.js';

function decode<T>(value: T | string): T { return typeof value === 'string' ? JSON.parse(value) as T : value; }

export async function getAccount(db: D1Database, id: string): Promise<AccountProfile | null> {
  const row = await db.prepare('SELECT payload_json FROM accounts WHERE account_id = ? LIMIT 1').bind(id).first<{payload_json: AccountProfile|string}>();
  return row ? decode(row.payload_json) : null;
}
export async function getAccountByPrimaryEmail(db: D1Database, email: string): Promise<AccountProfile | null> {
  const row = await db.prepare('SELECT payload_json FROM accounts WHERE LOWER(primary_email) = LOWER(?) LIMIT 1').bind(email).first<{payload_json: AccountProfile|string}>();
  return row ? decode(row.payload_json) : null;
}
export async function upsertAccount(db: D1Database, account: AccountProfile): Promise<void> {
  await db.prepare(`INSERT INTO accounts (
    account_id, primary_email, display_name, email_verified, status, auth_provider,
    last_login_at, payload_json, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(account_id) DO UPDATE SET
    primary_email = excluded.primary_email,
    display_name = excluded.display_name,
    email_verified = excluded.email_verified,
    status = excluded.status,
    auth_provider = excluded.auth_provider,
    last_login_at = excluded.last_login_at,
    payload_json = excluded.payload_json,
    updated_at = excluded.updated_at`)
    .bind(account.accountId, account.primaryEmail, account.displayName, account.emailVerified ? 1 : 0,
      account.status, account.authProvider ?? null, account.lastLoginAt ?? null, JSON.stringify(account),
      account.createdAt, account.updatedAt).run();
}
export async function getOrganization(db: D1Database, id: string): Promise<OrganizationProfile | null> {
  const row = await db.prepare('SELECT payload_json FROM organizations WHERE org_id = ? LIMIT 1').bind(id).first<{payload_json: OrganizationProfile|string}>();
  return row ? decode(row.payload_json) : null;
}
export async function listMembershipsForAccount(db: D1Database, id: string): Promise<Membership[]> {
  const r=await db.prepare('SELECT payload_json FROM memberships WHERE account_id = ? ORDER BY updated_at DESC').bind(id).all<{payload_json:Membership|string}>();
  return (r.results??[]).map(x=>decode(x.payload_json));
}
export async function upsertMembership(db:D1Database,m:Membership):Promise<void>{
 await db.prepare(`INSERT INTO memberships(membership_id,account_id,org_id,role,status,invited_at,joined_at,invited_by_account_id,payload_json,created_at,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,org_id) DO UPDATE SET membership_id=excluded.membership_id,role=excluded.role,status=excluded.status,invited_at=excluded.invited_at,joined_at=excluded.joined_at,invited_by_account_id=excluded.invited_by_account_id,payload_json=excluded.payload_json,created_at=excluded.created_at,updated_at=excluded.updated_at`)
 .bind(m.membershipId,m.accountId,m.orgId,m.role,m.status,m.invitedAt??null,m.joinedAt??null,m.invitedByAccountId??null,JSON.stringify(m),m.createdAt,m.updatedAt).run();
}
export async function listConsentRecordsForAccount(db:D1Database,id:string):Promise<ConsentRecord[]>{
 const r=await db.prepare('SELECT payload_json FROM consent_records WHERE account_id = ? ORDER BY updated_at DESC, consent_id ASC').bind(id).all<{payload_json:ConsentRecord|string}>();
 return (r.results??[]).map(x=>decode(x.payload_json));
}
export async function upsertConsentRecord(db:D1Database,c:ConsentRecord):Promise<void>{
 await db.prepare(`INSERT INTO consent_records(consent_id,scope,account_id,device_id,org_id,consent_version,consent_state,telemetry_level,consented_at,payload_json,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(consent_id) DO UPDATE SET scope=excluded.scope,account_id=excluded.account_id,device_id=excluded.device_id,org_id=excluded.org_id,consent_version=excluded.consent_version,consent_state=excluded.consent_state,telemetry_level=excluded.telemetry_level,consented_at=excluded.consented_at,payload_json=excluded.payload_json,updated_at=excluded.updated_at`)
 .bind(c.consentId,c.scope,c.accountId??null,c.deviceId??null,c.orgId??null,c.consentVersion,c.consentState,c.telemetryLevel??null,c.consentedAt,JSON.stringify(c),c.updatedAt).run();
}
