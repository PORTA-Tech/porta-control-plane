import type { DeviceProfile, DeviceRegistrationRequest } from '@porta/api-contracts';
import { getDeviceCredential, issueDeviceSecret, recordDeviceCredentialIssuance } from './deviceCredentials.js';
import { getDeviceProfile, upsertDeviceProfile } from './devices.js';
import type { D1Database } from './sentReports.js';
import { getAccount, getOrganization, listMembershipsForAccount, listConsentRecordsForAccount, upsertConsentRecord } from './identityStores.js';
import { findAuthSessionRecordByToken } from './authSessions.js';

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
function optionalString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}
function optionalConsent(value: unknown): boolean {
  return value === undefined || value === null || value === 'accepted' || value === 'declined' || value === 'revoked';
}
function optionalTelemetry(value: unknown): boolean {
  return value === undefined || value === null || value === 'essential' || value === 'enhanced';
}

export function parseDeviceRegistrationRequest(body: unknown): (DeviceRegistrationRequest & { supportsCredentialStorage?: boolean }) | null {
  if (!body || typeof body !== 'object') return null;
  const p = body as Record<string, unknown>;
  if (!nonEmpty(p.deviceId) || !nonEmpty(p.machineName) || !nonEmpty(p.platform) ||
      !nonEmpty(p.agentVersion) || !optionalString(p.deviceDisplayName) ||
      !optionalString(p.accountId) || !optionalString(p.orgId) ||
      !optionalConsent(p.deviceCaptureConsentState) ||
      !optionalString(p.deviceCaptureConsentVersion) || !optionalString(p.deviceCaptureConsentedAt) ||
      !optionalTelemetry(p.deviceCaptureTelemetryLevel) || !optionalString(p.sessionToken) ||
      !optionalString(p.localProofToken)) return null;
  return {
    deviceId: p.deviceId.trim(),
    machineName: p.machineName.trim(),
    deviceDisplayName: p.deviceDisplayName?.trim() ?? null,
    platform: p.platform.trim(),
    agentVersion: p.agentVersion.trim(),
    accountId: p.accountId?.trim() ?? null,
    orgId: p.orgId?.trim() ?? null,
    deviceCaptureConsentState: p.deviceCaptureConsentState ?? null,
    deviceCaptureConsentVersion: p.deviceCaptureConsentVersion?.trim() ?? null,
    deviceCaptureConsentedAt: p.deviceCaptureConsentedAt?.trim() ?? null,
    deviceCaptureTelemetryLevel: p.deviceCaptureTelemetryLevel ?? null,
    sessionToken: p.sessionToken?.trim() ?? null,
    localProofToken: p.localProofToken?.trim() ?? null,
    ...(p.supportsCredentialStorage === true ? { supportsCredentialStorage: true } : {})
  } as DeviceRegistrationRequest & { supportsCredentialStorage?: boolean };
}

const CREDENTIAL_STORAGE_MIN_AGENT = { major: 1, minor: 2, patch: 124 };
function canStoreIssuedCredential(payload: DeviceRegistrationRequest & { supportsCredentialStorage?: boolean }): boolean {
  if (payload.supportsCredentialStorage === true) return true;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(payload.agentVersion.trim());
  if (!match) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (major !== CREDENTIAL_STORAGE_MIN_AGENT.major) return major > CREDENTIAL_STORAGE_MIN_AGENT.major;
  if (minor !== CREDENTIAL_STORAGE_MIN_AGENT.minor) return minor > CREDENTIAL_STORAGE_MIN_AGENT.minor;
  return patch >= CREDENTIAL_STORAGE_MIN_AGENT.patch;
}

export async function registerDeviceOnD1(input: {
  db: D1Database;
  payload: DeviceRegistrationRequest & { supportsCredentialStorage?: boolean };
  sourceIp: string | null;
  userAgent: string | null;
}): Promise<{ value: { ok: true; linkState: 'linked' | 'unlinked'; device: DeviceProfile }; deviceSecret: string | null }> {
  const { db, payload } = input;
  const existing = await getDeviceProfile(db, payload.deviceId);
  const timestamp = new Date().toISOString();
  const profile: DeviceProfile = {
    deviceId: payload.deviceId,
    orgId: existing?.orgId ?? null,
    machineName: payload.machineName,
    deviceDisplayName: payload.deviceDisplayName ?? existing?.deviceDisplayName ?? payload.machineName,
    platform: payload.platform,
    agentVersion: payload.agentVersion,
    status: existing?.status ?? 'active',
    firstSeenAt: existing?.firstSeenAt ?? timestamp,
    lastSeenAt: timestamp,
    currentAccountId: existing?.currentAccountId ?? null,
    revokedAt: existing?.revokedAt ?? null,
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp
  };
  await upsertDeviceProfile(db, profile);

  let deviceSecret: string | null = null;
  // Registration is intentionally unauthenticated: the Windows service registers at boot
  // before a user signs in. Only already-linked, non-revoked devices on credential-capable
  // agent versions receive a one-time secret, and an existing credential is never replaced.
  if (canStoreIssuedCredential(payload) && profile.currentAccountId && profile.status !== 'revoked') {
    const existingCredential = await getDeviceCredential(db, profile.deviceId);
    if (!existingCredential) {
      const issued = await issueDeviceSecret(db, profile.deviceId);
      deviceSecret = issued.secret;
      await recordDeviceCredentialIssuance(db, {
        issuanceId: crypto.randomUUID(),
        deviceId: profile.deviceId,
        accountId: profile.currentAccountId,
        issuedAtUtc: issued.record.createdAtUtc,
        source: 'register-bootstrap',
        sourceIp: input.sourceIp,
        userAgent: input.userAgent,
        replacedExisting: false
      });
    }
  }
  return {
    value: { ok: true, linkState: profile.currentAccountId && profile.status === 'active' ? 'linked' : 'unlinked', device: profile },
    deviceSecret
  };
}


async function stableConsentId(scope:string,accountId:string,deviceId:string|null,orgId:string|null):Promise<string>{
 const raw=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(`porta-consent:${scope}:${accountId}:${deviceId??''}:${orgId??''}`)));
 const hex=Array.from(raw.slice(0,16),b=>b.toString(16).padStart(2,'0')).join('').split('');
 hex[12]='4'; hex[16]=((parseInt(hex[16]!,16)&3)|8).toString(16);
 const h=hex.join(''); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
async function syncRegistrationConsent(db:D1Database,p:DeviceRegistrationRequest,profile:DeviceProfile,timestamp:string):Promise<void>{
 const state=p.deviceCaptureConsentState??null;
 const version=p.deviceCaptureConsentVersion?.trim()??'';
 if(!p.accountId||!p.orgId||profile.currentAccountId!==p.accountId||profile.orgId!==p.orgId||!state||!version) return;
 const [account,org,memberships]=await Promise.all([getAccount(db,p.accountId),getOrganization(db,p.orgId),listMembershipsForAccount(db,p.accountId)]);
 if(!account||!org||!memberships.some(m=>m.orgId===p.orgId&&m.status==='active')) return;
 const records=await listConsentRecordsForAccount(db,p.accountId);
 const existing=records.filter(x=>x.scope==='device_capture'&&(x.deviceId??null)===p.deviceId&&(x.orgId??null)===p.orgId).sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))[0];
 const raw=p.deviceCaptureConsentedAt?.trim();
 const parsed=raw?Date.parse(raw):NaN;
 const consentedAt=Number.isFinite(parsed)?new Date(parsed).toISOString():timestamp;
 await upsertConsentRecord(db,{
  consentId:existing?.consentId??await stableConsentId('device_capture',p.accountId,p.deviceId,p.orgId),
  scope:'device_capture',accountId:p.accountId,deviceId:p.deviceId,orgId:p.orgId,
  consentVersion:version,consentState:state,telemetryLevel:p.deviceCaptureTelemetryLevel??null,
  consentedAt,updatedAt:timestamp
 });
}

export async function linkDeviceOnD1(db: D1Database, input: {deviceId:string;accountId:string;orgId:string}): Promise<{status:number;body:Record<string,unknown>}> {
  const device=await getDeviceProfile(db,input.deviceId);
  if(!device) return {status:404,body:{error_code:'DEVICE_NOT_FOUND',message:'Device profile was not found.'}};
  if(device.status==='revoked') return {status:409,body:{error_code:'DEVICE_REVOKED',message:'Revoked devices cannot be linked to an account.'}};
  const account=await getAccount(db,input.accountId);
  if(!account) return {status:404,body:{error_code:'ACCOUNT_NOT_FOUND',message:'Account profile was not found.'}};
  const org=await getOrganization(db,input.orgId);
  if(!org) return {status:404,body:{error_code:'ORGANIZATION_NOT_FOUND',message:'Organization profile was not found.'}};
  const memberships=await listMembershipsForAccount(db,input.accountId);
  if(!memberships.some(m=>m.orgId===input.orgId&&m.status==='active'))
    return {status:409,body:{error_code:'MEMBERSHIP_NOT_ACTIVE',message:'Account is not actively linked to the organization.'}};
  const now=new Date().toISOString();
  const updated:DeviceProfile={...device,status:'active',orgId:input.orgId,currentAccountId:input.accountId,lastSeenAt:now,updatedAt:now};
  await upsertDeviceProfile(db,updated);
  return {status:200,body:{ok:true,linkState:'linked',device:updated}};
}

export async function unlinkDeviceOnD1(db:D1Database,input:{deviceId:string;accountId:string;orgId?:string|null}):Promise<{status:number;body:Record<string,unknown>}>{
 const device=await getDeviceProfile(db,input.deviceId);
 if(!device) return {status:404,body:{error_code:'DEVICE_NOT_FOUND',message:'Device profile was not found.'}};
 if(device.currentAccountId!==input.accountId || (input.orgId && device.orgId!==input.orgId))
  return {status:409,body:{error_code:'DEVICE_LINK_MISMATCH',message:'Device is not linked to the requested account or organization.'}};
 const now=new Date().toISOString();
 const updated:DeviceProfile={...device,status:'unlinked',orgId:null,currentAccountId:null,lastSeenAt:now,updatedAt:now};
 await upsertDeviceProfile(db,updated);
 return {status:200,body:{ok:true,linkState:'unlinked',device:updated}};
}

export async function issueCredentialForAccount(db:D1Database,deviceId:string,accountId:string,sourceIp:string|null,userAgent:string|null):Promise<{status:number;body:Record<string,unknown>}>{
 const device=await getDeviceProfile(db,deviceId);
 if(!device) return {status:404,body:{error_code:'DEVICE_NOT_FOUND',message:'Device profile was not found.'}};
 if(device.currentAccountId!==accountId) return {status:403,body:{error_code:'ACCOUNT_MISMATCH',message:'A device credential may only be issued for a device linked to the signed-in account.'}};
 if(device.status==='revoked') return {status:409,body:{error_code:'DEVICE_REVOKED',message:'This device was revoked and cannot be issued a credential.'}};
 const existing=await getDeviceCredential(db,deviceId);
 const issued=await issueDeviceSecret(db,deviceId);
 await recordDeviceCredentialIssuance(db,{issuanceId:crypto.randomUUID(),deviceId,accountId,issuedAtUtc:issued.record.createdAtUtc,source:'account-session',sourceIp,userAgent,replacedExisting:existing!==null});
 return {status:200,body:{ok:true,deviceId,deviceSecret:issued.secret,issuedAtUtc:issued.record.createdAtUtc}};
}

export async function authenticateAccountSession(db:D1Database,token:string):Promise<{accountId:string;userId:string}|null>{
 const session=await findAuthSessionRecordByToken(db,token);
 if(!session || session.session_type !== 'access' || session.revoked_at_utc) return null;
 const expiresAt = Date.parse(session.expires_at_utc);
 if(!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
 return {accountId:session.account_id,userId:session.user_id};
}
