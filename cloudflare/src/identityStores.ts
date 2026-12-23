import type { AccountProfile, OrganizationProfile, Membership, ConsentRecord } from '@porta/api-contracts';
import type { StoredAuthUserRecord } from './authUsers.js';
import { appendGrowthEventOnD1 } from './growthEvents.js';
import type { D1Database } from './sentReports.js';

function decode<T>(value: T | string): T { return typeof value === 'string' ? JSON.parse(value) as T : value; }

export async function listAccountsOnD1(db: D1Database): Promise<AccountProfile[]> {
  const rows = await db.prepare('SELECT payload_json FROM accounts ORDER BY created_at ASC, account_id ASC')
    .all<{ payload_json: AccountProfile | string }>();
  return (rows.results ?? []).map(row => decode(row.payload_json));
}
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
export async function listMembershipsForOrganization(db: D1Database, id: string): Promise<Membership[]> {
  const r = await db.prepare('SELECT payload_json FROM memberships WHERE org_id = ? ORDER BY updated_at DESC').bind(id).all<{payload_json: Membership|string}>();
  return (r.results ?? []).map(x => decode(x.payload_json));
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
 
export async function upsertOrganization(db: D1Database, organization: OrganizationProfile): Promise<void> {
  await db.prepare(`INSERT INTO organizations (
    org_id, org_name, org_slug, plan_tier, billing_account_id, payload_json, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(org_id) DO UPDATE SET org_name = excluded.org_name, org_slug = excluded.org_slug,
    plan_tier = excluded.plan_tier, billing_account_id = excluded.billing_account_id,
    payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
    .bind(organization.orgId, organization.orgName, organization.orgSlug ?? null,
      organization.planTier, organization.billingAccountId ?? null, JSON.stringify(organization),
      organization.createdAt, organization.updatedAt).run();
}

function slugSegment(value: string): string {
  return value.normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'workspace';
}

async function stableConsentId(scope: string, accountId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`porta-consent:${scope}:${accountId}::`)
  ));
  const hex = Array.from(digest.slice(0, 16), b => b.toString(16).padStart(2, '0')).join('').split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16] ?? '8', 16) & 3) | 8).toString(16);
  const value = hex.join('');
  return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;
}

export async function ensureAuthAccountIdentity(
  db: D1Database, user: Pick<StoredAuthUserRecord, 'account_id'|'user_id'|'display_name'|'source'>,
  account: AccountProfile
): Promise<void> {
  if (user.source !== 'default' && user.user_id.includes('@')) {
    const memberships = await listMembershipsForAccount(db, account.accountId);
    if (!memberships.some(m => m.status === 'active')) {
      const now = new Date().toISOString();
      const orgId = crypto.randomUUID();
      const emailSeed = account.primaryEmail.split('@')[0] || account.accountId;
      const organization: OrganizationProfile = {
        orgId, orgName: `${account.displayName.trim() || 'Personal'} Workspace`,
        orgSlug: `${slugSegment(emailSeed)}-${account.accountId.slice(0, 8)}`,
        planTier: 'starter', billingAccountId: null, createdAt: now, updatedAt: now
      };
      const membership: Membership = {
        membershipId: crypto.randomUUID(), accountId: account.accountId, orgId,
        role: 'owner', status: 'active', invitedAt: now, joinedAt: now,
        invitedByAccountId: account.accountId, createdAt: now, updatedAt: now
      };
      await upsertOrganization(db, organization);
      await upsertMembership(db, membership);
      await appendGrowthEventOnD1(db, {
        eventKey: `membership_joined:${membership.membershipId}`,
        eventType: 'membership_joined', accountId: account.accountId,
        userId: account.primaryEmail, orgId: organization.orgId,
        occurredAtUtc: now, source: 'auto_workspace_provision',
        metadata: { membershipId: membership.membershipId, membershipRole: membership.role }
      });
    }
  }

  const consents = await listConsentRecordsForAccount(db, account.accountId);
  const existing = consents.find(c => c.scope === 'account_legal' && !c.deviceId && !c.orgId);
  if (!existing || existing.consentState !== 'accepted' || existing.consentVersion !== 'v1') {
    const now = new Date().toISOString();
    const consent: ConsentRecord = {
      consentId: existing?.consentId ?? await stableConsentId('account_legal', account.accountId),
      scope: 'account_legal', accountId: account.accountId, deviceId: null, orgId: null,
      consentVersion: 'v1', consentState: 'accepted', telemetryLevel: null,
      consentedAt: existing?.consentState === 'accepted' ? existing.consentedAt : now,
      updatedAt: now
    };
    await upsertConsentRecord(db, consent);
  }
}
