import { getReportPageByToken, type D1Database } from './src/sentReports.js';
import { parseDeviceRegistrationRequest, registerDeviceOnD1, linkDeviceOnD1, unlinkDeviceOnD1, issueCredentialForAccount, authenticateAccountSession } from './src/deviceIdentity.js';
import { handleReports } from './src/reports.js';
import { handleAuth } from './src/auth.js';
import { handleIdentity } from './src/identity.js';
import { requireDeviceAuth, attachDeviceIdentity, allowDeviceAccountAccess } from './src/deviceAuth.js';
import { appendMachineActionEventOnD1, isMachineActionEvent } from './src/machineActions.js';
import { normalizeMachineSummary, saveMachineSummary, reconcileSummaryDevice, appendUptimeSampleOnD1, reconcileActionEventDeviceOnD1 } from './src/machineSummaries.js';
import { recordHeartbeatOnD1, recordTelemetryBatchOnD1, listPresenceOnD1 } from './src/agentPresence.js';
import { upsertDailyStatsOnD1 } from './src/dailyStats.js';
import { recomputeUserHistoryOnD1, getUserContextOnD1 } from './src/userHistory.js';
import { getKnownCategories, queueUnknownCategories } from './src/appCategoryLabelStore.js';
import { hasTrustworthySummaryActivity, recordMachineInstalledOnD1, recordActiveDayAndMaybeActivateOnD1 } from './src/growthActivity.js';
import { runAppCategoryCategorizationOnD1 } from './src/appCategoryWorker.js';
import { buildNarrativeLineOnD1, isNarrativeKind } from './src/narrative.js';
import { handleWeeklyDigest } from './src/weeklyDigest.js';
import { handleDailyDigest, runDailyDigestFallbackOnD1 } from './src/dailyDigest.js';
import { evaluatePolicyEngineOnD1, getPolicyEngineStateOnD1 } from './src/policyEngine.js';
import { findAuthSessionRecordByToken } from './src/authSessions.js';
import { findAuthUserRecordByUserId } from './src/authUsers.js';
import { getAccount } from './src/identityStores.js';
import { resolveAssignedRoleForUserOnD1 } from './src/rbacStore.js';
import { evaluateSLOGatesOnD1, type SLOMetricsOnD1 } from './src/sloEvaluator.js';
import { evaluateCohortsOnD1 } from './src/cohortEvaluation.js';
import { evaluateExperimentOnD1, listExperimentEventsOnD1, stopExperimentOnD1 } from './src/experimentEvaluation.js';
import { evaluateSystemHealthOnD1, recordSystemApiRequestOnD1, recordSystemUiHealthSampleOnD1 } from './src/systemHealth.js';

interface Env {
  PORTA_OPERATOR_KEY?: string;
  PORTA_OPERATOR_KEY_ROLE?: string;
  CONTROL_PLANE_SIGNING_PRIVATE_KEY_PEM?: string;
  CONTROL_PLANE_ADAPTER_EXPANSION_ENABLED?: string;
  ROLLOUT_MIN_SAMPLE_MACHINES?: string;
  DB: D1Database;
  RESEND_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  PORTA_PUBLIC_BASE_URL?: string;
  PORTA_DEVICE_AUTH_MODE?: string;
  AUTH_SESSION_TTL_MINUTES?: string;
  AUTH_REFRESH_TTL_MINUTES?: string;
  AUTH_REAUTH_TTL_MINUTES?: string;
  AUTH_ALLOW_SELF_REGISTER?: string;
  AUTH_ALLOW_SELF_REGISTER_ADMIN?: string;
  AUTH_REQUIRE_SIGNUP_CODE?: string;
  AUTH_ACCESS_CODE_TTL_MINUTES?: string;
  CONTROL_PLANE_SIGNING_PUBLIC_KEY_PEM?: string;
  CONTROL_PLANE_PUBLIC_KEY_PEM?: string;
  CONTROL_PLANE_TRUSTED_ISSUERS?: string;
  CONTROL_PLANE_CLOCK_SKEW_MS?: string;
  NODE_STALE_HEARTBEAT_SECONDS?: string;
  CONTROL_PLANE_REALTIME_STREAM_ENABLED?: string;
  SYSTEM_HEALTH_MIN_REPORTING_MACHINES?: string;
  SYSTEM_HEALTH_MIN_COVERAGE_PCT?: string;
  SYSTEM_HEALTH_API_P95_THRESHOLD_MS?: string;
  SYSTEM_HEALTH_ERROR_RATE_PCT_THRESHOLD?: string;
  SYSTEM_HEALTH_REFRESH_FAILED_PCT_THRESHOLD?: string;
  SYSTEM_HEALTH_MESSAGE_AGE_CRITICAL_SECONDS?: string;
  SYSTEM_HEALTH_MESSAGE_AGE_WARNING_SECONDS?: string;
  SLO_TRIGGER_ERROR_RATE_PCT?: string;
  SLO_TRIGGER_P99_LATENCY_MS?: string;
  SLO_TRIGGER_DEGRADATION_RATE_PCT?: string;
  SLO_TRIGGER_HEARTBEAT_GAP_INTERVALS?: string;
  SLO_RECOVERY_ERROR_RATE_PCT?: string;
  SLO_RECOVERY_P99_LATENCY_MS?: string;
  SLO_RECOVERY_DEGRADATION_RATE_PCT?: string;
  SLO_RECOVERY_HEARTBEAT_GAP_INTERVALS?: string;
  SLO_ROLLING_WINDOW_MS?: string;
  SLO_RECOVERY_HOLD_MS?: string;
}

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer'
};

const REPORT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

function response(body: BodyInit | null, status: number, headers: HeadersInit = {}): Response {
  const result = new Headers(SECURITY_HEADERS);
  new Headers(headers).forEach((value, key) => result.set(key, value));
  return new Response(body, { status, headers: result });
}

export async function authorizeOperator(request: Request, env: Env, allowedRoles: string[]): Promise<string | null> {
  const authorization = request.headers.get('authorization') ?? '';
  const bearer = /^Bearer\s+(.+)$/i.exec(authorization)?.[1]?.trim();
  if (bearer) {
    const session = await findAuthSessionRecordByToken(env.DB, bearer);
    if (!session || session.session_type !== 'access' || session.revoked_at_utc ||
        !Number.isFinite(Date.parse(session.expires_at_utc)) || Date.parse(session.expires_at_utc) <= Date.now()) return null;
    const [user, account] = await Promise.all([
      findAuthUserRecordByUserId(env.DB, session.user_id),
      getAccount(env.DB, session.account_id)
    ]);
    if (!user || user.status !== 'active' || !account || account.status !== 'active') return null;
    const role = await resolveAssignedRoleForUserOnD1(env.DB, session.user_id, user.role);
    return allowedRoles.includes(role) ? session.user_id : null;
  }
  const configuredKey = env.PORTA_OPERATOR_KEY ?? '';
  const suppliedKey = request.headers.get('x-operator-key') ?? '';
  // The shared key is a single configured identity, not permission to self-assign a
  // role through x-operator-role. Default it to operator; higher privileges require
  // a session whose effective role is resolved from D1 RBAC assignments.
  const role = (env.PORTA_OPERATOR_KEY_ROLE ?? 'operator').toLowerCase();
  const operatorId = request.headers.get('x-operator-id')?.trim() ?? '';
  return !!configuredKey && suppliedKey === configuredKey && !!operatorId && allowedRoles.includes(role) ? operatorId : null;
}

function notFound(): Response {
  return response(
    '<!doctype html><meta name="robots" content="noindex"><title>Not found</title><p>This report link is not valid.</p>',
    404,
    {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': REPORT_CSP,
      'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
      'Cache-Control': 'private, no-store'
    }
  );
}

async function handleWorkerRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const weeklyDigestResponse = await handleWeeklyDigest(request, env);
    if (weeklyDigestResponse) return weeklyDigestResponse;
    const dailyDigestResponse = await handleDailyDigest(request, env);
    if (dailyDigestResponse) return dailyDigestResponse;

    if (url.pathname.startsWith('/api/auth/')) {
      try {
        const authResponse = await handleAuth(request, env);
        if (authResponse) return response(authResponse.body, authResponse.status, authResponse.headers);
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/device/register') {
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const payload = parseDeviceRegistrationRequest(body);
      if (!payload) {
        return response(JSON.stringify({ error_code: 'VALIDATION_ERROR', message: 'Invalid device registration payload.' }), 400, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
      try {
        const result = await registerDeviceOnD1({
          db: env.DB, payload,
          sourceIp: request.headers.get('cf-connecting-ip'),
          userAgent: request.headers.get('user-agent')
        });
        return response(JSON.stringify(result.deviceSecret
          ? { ...result.value, deviceSecret: result.deviceSecret }
          : result.value), 200, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (method === 'POST' && ['/api/device/link-account','/api/device/unlink-account','/api/device/issue-credential'].includes(url.pathname)) {
      const auth = request.headers.get('authorization') ?? '';
      const token = /^Bearer\\s+(.+)$/i.exec(auth)?.[1]?.trim();
      if (!token) return response(JSON.stringify({error:'unauthorized',error_code:'SESSION_REQUIRED'}),401,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      let session: {accountId:string;userId:string}|null;
      try { session=await authenticateAccountSession(env.DB,token); }
      catch { return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); }
      if (!session) return response(JSON.stringify({error:'unauthorized',error_code:'SESSION_EXPIRED'}),401,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      let body: unknown;
      try { body=await request.json(); } catch { body=null; }
      const p=body&&typeof body==='object'?body as Record<string,unknown>:{};
      const deviceId=typeof p.deviceId==='string'?p.deviceId.trim():'';
      if(!deviceId) return response(JSON.stringify({error_code:'VALIDATION_ERROR',message:'A deviceId is required.'}),400,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      try {
        let result:{status:number;body:Record<string,unknown>};
        if(url.pathname==='/api/device/link-account'){
          const accountId=typeof p.accountId==='string'?p.accountId.trim():'';
          const orgId=typeof p.orgId==='string'?p.orgId.trim():'';
          if(!accountId||!orgId) return response(JSON.stringify({error_code:'VALIDATION_ERROR',message:'deviceId, accountId and orgId are required.'}),400,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
          if(accountId!==session.accountId) return response(JSON.stringify({error_code:'ACCOUNT_MISMATCH',message:'The signed-in account may only link a device to itself.'}),403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
          result=await linkDeviceOnD1(env.DB,{deviceId,accountId,orgId});
        } else if(url.pathname==='/api/device/unlink-account'){
          if(p.accountId!==undefined && p.accountId!==null && p.accountId!==session.accountId) return response(JSON.stringify({error_code:'ACCOUNT_MISMATCH',message:'The signed-in account may only unlink a device from itself.'}),403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
          result=await unlinkDeviceOnD1(env.DB,{deviceId,accountId:session.accountId,orgId:typeof p.orgId==='string'?p.orgId:null});
        } else {
          result=await issueCredentialForAccount(env.DB,deviceId,session.accountId,request.headers.get('cf-connecting-ip'),request.headers.get('user-agent'));
        }
        return response(JSON.stringify(result.body),result.status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      } catch {
        return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      }
    }

    if (method === 'GET' && url.pathname === '/health') {
      return response(JSON.stringify({ ok: true, service: 'reporta-control-plane', runtime: 'cloudflare-workers' }), 200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
      });
    }

    if (method === 'GET' && url.pathname.startsWith('/r/')) {
      const token = url.pathname.slice(3);
      let html: string | null;

      try {
        html = await getReportPageByToken(env.DB, token);
      } catch {
        return response('Service temporarily unavailable', 503, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
        });
      }

      if (!html) return notFound();

      return response(html, 200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': REPORT_CSP,
        'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet',
        'Cache-Control': 'private, no-store'
      });
    }







    if (method === 'POST' && url.pathname === '/api/agent/narrative') {
      const auth = await requireDeviceAuth(env.DB,request,env);
      if (!auth.allowed) return response(JSON.stringify(auth.body),auth.status,{
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
      });
      try {
        let payload:unknown;
        try { payload=await request.json(); } catch { payload=null; }
        const body=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload as Record<string,unknown>:{};
        const accountId=typeof body.accountId==='string'?body.accountId.trim():'';
        const dateLocal=typeof body.dateLocal==='string'&&/^\\d{4}-\\d{2}-\\d{2}$/.test(body.dateLocal.trim())?body.dateLocal.trim():'';
        const kind=isNarrativeKind(body.kind)?body.kind:null;
        if(!accountId||!dateLocal||!kind)return response(JSON.stringify({line:null,error:'accountId, dateLocal and a valid kind are required'}),400,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
        const situation=body.situation&&typeof body.situation==='object'&&!Array.isArray(body.situation)
          ? body.situation as Record<string,unknown> : {};
        const line=await buildNarrativeLineOnD1(env.DB,env.ANTHROPIC_API_KEY??'',accountId,dateLocal,kind,situation);
        return response(JSON.stringify({line}),200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      } catch {
        return response(JSON.stringify({line:null}),200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/categories/resolve') {
      try {
        const auth = await requireDeviceAuth(env.DB,request,env);
        if (!auth.allowed) return response(JSON.stringify(auth.body),auth.status,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
        let payload:unknown;
        try { payload=await request.json(); } catch { payload=null; }
        const body=payload&&typeof payload==='object'&&!Array.isArray(payload)?payload as Record<string,unknown>:{};
        const agentId=typeof body.agentId==='string'?body.agentId.trim():'';
        if(!agentId)return response(JSON.stringify({error:'agentId is required'}),400,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
        const raw=Array.isArray(body.tokens)?body.tokens:[];
        const tokens=raw.filter((x):x is string=>typeof x==='string').slice(0,100);
        const mappings=await getKnownCategories(env.DB,tokens);
        const unresolved=tokens.filter(t=>!(t.trim().toLowerCase() in mappings));
        const pending=await queueUnknownCategories(env.DB,unresolved);
        return response(JSON.stringify({mappings,pending}),200,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      } catch {
        return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      }
    }

    if (method === 'GET' && url.pathname === '/api/agent/user-context') {
      try {
        const identity = await attachDeviceIdentity(env.DB,request);
        const accountId = url.searchParams.get('accountId')?.trim() ?? '';
        if (!accountId) return response(JSON.stringify({error:'accountId required'}),400,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
        const access = await allowDeviceAccountAccess(env.DB,identity,accountId,env);
        if (!access.allowed) return response(JSON.stringify({
          error:'forbidden',error_code:'DEVICE_ACCOUNT_MISMATCH',
          message:'This device is not linked to the requested account.'
        }),403,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
        const context = await getUserContextOnD1(env.DB,accountId);
        return response(JSON.stringify(context),200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      } catch {
        return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/daily-stats') {
      const auth = await requireDeviceAuth(env.DB, request, env);
      if (!auth.allowed) return response(JSON.stringify(auth.body), auth.status, {
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
      });
      let payload: unknown;
      try { payload = await request.json(); } catch { payload = null; }
      const body = payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown> : {};
      const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
      if (!accountId) return response(JSON.stringify({error:'accountId is required'}),400,{
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
      });
      const dateLocal = typeof body.dateLocal === 'string' ? body.dateLocal.trim() : '';
      if (!dateLocal) return response(JSON.stringify({error:'dateLocal is required'}),400,{
        'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
      });
      try {
        const saved = await upsertDailyStatsOnD1(env.DB,accountId,body);
        if (!saved) return response(JSON.stringify({error:'dateLocal is invalid'}),400,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
        try { await recomputeUserHistoryOnD1(env.DB,accountId); } catch { /* history refresh is best-effort, matching the source service */ }
        return response(JSON.stringify({accepted:true}),202,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      } catch {
        return response(JSON.stringify({error:'internal error'}),500,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      }
    }

    if (method === 'GET' && url.pathname === '/api/agent/presence') {
      try {
        const presence = await listPresenceOnD1(env.DB);
        return response(JSON.stringify(presence), 200, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/heartbeat') {
      let payload: unknown;
      try { payload = await request.json(); } catch { payload = null; }
      const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
      const agentId = typeof p.agentId === 'string' ? p.agentId.trim() : '';
      if (!agentId) return response(JSON.stringify({ error: 'agentId is required' }), 400, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      try {
        const record = await recordHeartbeatOnD1(env.DB,payload);
        if (!record) return response(JSON.stringify({ error: 'agentId is required' }), 400, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
        return response(JSON.stringify({
          accepted: true, agentId, heartbeatCount: record.heartbeatCount,
          config_seq: record.configSeq, config_version: record.configVersion,
          signature_validity: record.signatureValidity, applied_at_utc: null
        }), 202, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      } catch {
        return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/telemetry') {
      let payload: unknown;
      try { payload = await request.json(); } catch { payload = null; }
      const batch = Array.isArray(payload) ? payload : [];
      try {
        await recordTelemetryBatchOnD1(env.DB,batch);
        return response(JSON.stringify({ accepted: true, count: batch.length }), 202, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({error:'Service temporarily unavailable'}),503,{
          'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/machine-summary') {
      try {
        let raw: unknown;
        try { raw = await request.json(); } catch { raw = null; }
        const normalized = normalizeMachineSummary(raw);
        if (!normalized) return response(JSON.stringify({ error: 'invalid machine summary payload' }), 400, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
        const identity = await attachDeviceIdentity(env.DB, request);
        const credentialMatchesPayload = identity.deviceAuthenticated &&
          (!normalized.deviceId || normalized.deviceId === identity.authenticatedDeviceId);
        const trusted = identity.deviceAuthenticated && credentialMatchesPayload;
        const payload = trusted ? normalized : {
          ...normalized, accountId: null, orgId: null
        };
        const reconciledDevice = await reconcileSummaryDevice(env.DB, payload, trusted);
        await saveMachineSummary(env.DB, payload);
        await appendUptimeSampleOnD1(env.DB,payload);
        if (trusted) {
          try {
            await recordMachineInstalledOnD1(env.DB,payload,(typeof payload.accountId === 'string' ? payload.accountId : null) ?? reconciledDevice?.currentAccountId ?? null,
              typeof payload.orgId === 'string' ? payload.orgId : null);
          } catch { /* installation event is idempotent and must not block machine summary ingestion */ }
          if (reconciledDevice?.status === 'active' && reconciledDevice.currentAccountId && hasTrustworthySummaryActivity(payload)) {
            await recordActiveDayAndMaybeActivateOnD1(env.DB,{accountId:reconciledDevice.currentAccountId,
              orgId:reconciledDevice.orgId ?? (typeof payload.orgId==='string'?payload.orgId:null),report:payload});
          }
        }
        return response(JSON.stringify({ accepted: true, machineId: payload.machineId, reportedAtUtc: payload.reportedAtUtc }), 202, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (method === 'POST' && url.pathname === '/api/agent/action-events') {
      try {
        const decision = await requireDeviceAuth(env.DB, request, env);
        if (!decision.allowed) {
          return response(JSON.stringify(decision.body), decision.status, {
            'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
          });
        }
        let payload: unknown;
        try { payload = await request.json(); } catch { payload = null; }
        const events = Array.isArray(payload) ? payload : [];
        if (!events.every(isMachineActionEvent)) {
          return response(JSON.stringify({ error: 'invalid machine action event payload' }), 400, {
            'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
          });
        }
        const seenDeviceIds = new Set<string>();
        for (const event of events) {
          const deviceId = typeof event.deviceId === 'string' ? event.deviceId.trim() : '';
          if (deviceId && !seenDeviceIds.has(deviceId)) {
            await reconcileActionEventDeviceOnD1(env.DB,{deviceId,machineName:event.machineId,
              reportedAtUtc:event.timestampUtc,accountId:event.accountId,orgId:event.orgId});
            seenDeviceIds.add(deviceId);
          }
          await appendMachineActionEventOnD1(env.DB, event);
        }
        return response(JSON.stringify({ accepted: true, count: events.length }), 202, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/cohorts/evaluate' && method === 'GET') {
      let operatorId: string | null = null;
      try { operatorId = await authorizeOperator(request, env, ['viewer', 'operator', 'admin']); } catch { operatorId = null; }
      if (!operatorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      try {
        const result = await evaluateCohortsOnD1(env.DB, {
          ...(url.searchParams.get('window') ? { window: url.searchParams.get('window')! } : {}),
          ...(url.searchParams.get('baseline_cohort_id') ? { baselineCohortId: url.searchParams.get('baseline_cohort_id')! } :
            url.searchParams.get('baselineCohortId') ? { baselineCohortId: url.searchParams.get('baselineCohortId')! } : {}),
          actorId: operatorId
        }, env as unknown as Record<string, unknown>);
        return response(JSON.stringify(result), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'Cohort evaluation unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/slo/evaluate' && method === 'POST') {
      let operatorId: string | null = null;
      try { operatorId = await authorizeOperator(request, env, ['operator']); } catch { operatorId = null; }
      if (!operatorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED', message: 'Operator authentication and SLO permission are required.' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      let raw: unknown;
      try { raw = await request.json(); } catch { raw = null; }
      const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const metrics = body as Record<string, unknown>;
      const valid = typeof metrics.cohortId === 'string' && metrics.cohortId.trim().length > 0 &&
        typeof metrics.windowStartUtc === 'string' && Number.isFinite(Date.parse(metrics.windowStartUtc)) &&
        typeof metrics.windowEndUtc === 'string' && Number.isFinite(Date.parse(metrics.windowEndUtc)) &&
        ['errorRatePct','p99LatencyMs','degradationRatePct','heartbeatGapIntervals'].every(key =>
          typeof metrics[key] === 'number' && Number.isFinite(metrics[key]));
      if (!valid) return response(JSON.stringify({ error: 'invalid_request' }), 400, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      try {
        const result = await evaluateSLOGatesOnD1(env.DB, metrics as unknown as SLOMetricsOnD1, operatorId, env as unknown as Record<string, unknown>);
        return response(JSON.stringify(result), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'SLO evaluation unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/policy/evaluate' && method === 'POST') {
      let operatorId: string | null = null;
      try { operatorId = await authorizeOperator(request, env, ['operator', 'admin']); } catch { operatorId = null; }
      if (!operatorId) {
        return response(JSON.stringify({ error_code: 'RBAC_DENIED', message: 'Operator authentication and policy permission are required.' }), 403, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
      let raw: unknown;
      try { raw = await request.json(); } catch { raw = null; }
      const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
      const metrics = Array.isArray(body.metrics) ? body.metrics : [];
      const validMetric = (m: unknown): boolean => {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
        const x = m as Record<string, unknown>;
        return typeof x.schema_name === 'string' && x.schema_name.length > 0 &&
          typeof x.metric_name === 'string' && x.metric_name.length > 0 &&
          ['avg','p95','p99','max','min'].includes(String(x.aggregation)) &&
          Number.isInteger(x.window_seconds) && Number(x.window_seconds) > 0 &&
          typeof x.value === 'number' && Number.isFinite(x.value);
      };
      if (typeof body.environment !== 'string' || !body.environment.trim() || metrics.length > 100 || !metrics.every(validMetric) ||
          (body.service !== undefined && typeof body.service !== 'string') ||
          (body.region !== undefined && typeof body.region !== 'string') ||
          (body.timestamp !== undefined && (typeof body.timestamp !== 'string' || !Number.isFinite(Date.parse(body.timestamp)))) ||
          (body.correlation_id !== undefined && typeof body.correlation_id !== 'string') ||
          (body.kill_switch_enabled !== undefined && typeof body.kill_switch_enabled !== 'boolean')) {
        return response(JSON.stringify({ error: 'invalid_request' }), 400, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
      try {
        const result = await evaluatePolicyEngineOnD1(env.DB, {
          environment: body.environment.trim(), metrics: metrics as import('./src/policyEngine.js').PolicyMetricSample[],
          ...(typeof body.service === 'string' && body.service ? { service: body.service } : {}),
          ...(typeof body.region === 'string' && body.region ? { region: body.region } : {}),
          ...(typeof body.timestamp === 'string' ? { timestamp: body.timestamp } : {}),
          ...(typeof body.correlation_id === 'string' && body.correlation_id ? { correlation_id: body.correlation_id } : {}),
          ...(typeof body.kill_switch_enabled === 'boolean' ? { kill_switch_enabled: body.kill_switch_enabled } : {})
        }, env.CONTROL_PLANE_SIGNING_PRIVATE_KEY_PEM ?? '');
        return response(JSON.stringify(result), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'Policy evaluation unavailable; no intervention was confirmed.' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    const policyStateParts = url.pathname.split('/');
    const policyStateMatch = policyStateParts.length === 6 && policyStateParts[1] === 'v1' && policyStateParts[2] === 'policy' && policyStateParts[3] === 'state' ? policyStateParts : null;
    if (policyStateMatch && method === 'GET' && /^[a-z0-9._-]+$/i.test(policyStateMatch[4] ?? '') && /^[a-z0-9._-]+$/i.test(policyStateMatch[5] ?? '')) {
      let operatorId: string | null = null;
      try { operatorId = await authorizeOperator(request, env, ['operator', 'admin', 'auditor']); } catch { operatorId = null; }
      if (!operatorId) {
        return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
      try {
        const state = await getPolicyEngineStateOnD1(env.DB, decodeURIComponent(policyStateMatch[4]!), decodeURIComponent(policyStateMatch[5]!));
        return response(JSON.stringify(state ?? { error: 'not_found' }), state ? 200 : 404, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/system/health' && method === 'GET') {
      let actorId: string | null = null;
      try { actorId = await authorizeOperator(request, env, ['viewer', 'developer', 'operator', 'admin', 'auditor']); } catch { actorId = null; }
      if (!actorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      try {
        const result = await evaluateSystemHealthOnD1(env.DB, env as unknown as Record<string, unknown>);
        return response(JSON.stringify({
          ...result, fleet_reporting: { persistence_mode: 'd1', database_configured: true }
        }), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'System health unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/system/ui-metrics' && method === 'POST') {
      let actorId: string | null = null;
      try { actorId = await authorizeOperator(request, env, ['viewer', 'developer', 'operator', 'admin', 'auditor']); } catch { actorId = null; }
      if (!actorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
      try {
        await recordSystemUiHealthSampleOnD1(env.DB, payload);
        return response(JSON.stringify({ ok: true }), 202, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'System UI metrics unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/experiments/evaluate' && method === 'POST') {
      let actorId: string | null = null;
      try { actorId = await authorizeOperator(request, env, ['viewer', 'operator', 'admin']); } catch { actorId = null; }
      if (!actorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const definition = body && typeof body === 'object' && !Array.isArray(body) ? body as import('./src/experimentEvaluation.js').ExperimentDefinitionInput : {};
      try {
        const result = await evaluateExperimentOnD1(env.DB, {
          actorId, definition, env: env as unknown as Record<string, unknown>
        });
        return response(JSON.stringify(result), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'Experiment evaluation unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname === '/v1/experiments/events' && method === 'GET') {
      let actorId: string | null = null;
      try { actorId = await authorizeOperator(request, env, ['viewer', 'operator', 'admin']); } catch { actorId = null; }
      if (!actorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      const experimentId = url.searchParams.get('experiment_id')?.trim() || undefined;
      const rawLimit = Number(url.searchParams.get('limit'));
      try {
        const events = await listExperimentEventsOnD1(env.DB, {
          ...(experimentId ? { experimentId } : {}),
          ...(Number.isFinite(rawLimit) && rawLimit > 0 ? { limit: rawLimit } : {})
        });
        return response(JSON.stringify(events), 200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      } catch {
        return response(JSON.stringify({ error: 'Experiment events unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    const experimentStopMatch = url.pathname.match(/^\/v1\/experiments\/([a-z0-9-]+)\/stop$/i);
    if (experimentStopMatch && method === 'POST') {
      let actorId: string | null = null;
      try { actorId = await authorizeOperator(request, env, ['operator', 'admin']); } catch { actorId = null; }
      if (!actorId) return response(JSON.stringify({ error_code: 'RBAC_DENIED' }), 403, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
      let body: unknown;
      try { body = await request.json(); } catch { body = null; }
      const reason = body && typeof body === 'object' && typeof (body as Record<string, unknown>).reason === 'string'
        ? String((body as Record<string, unknown>).reason) : undefined;
      try {
        const result = await stopExperimentOnD1(env.DB, {
          actorId, experimentId: experimentStopMatch[1]!,
          ...(reason ? { reason } : {})
        });
        return response(JSON.stringify(result), result.stopped ? 200 : 404, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      } catch {
        return response(JSON.stringify({ error: 'Experiment stop unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname.startsWith('/v1/')) {
      try {
        const identityResponse = await handleIdentity(request, env.DB, env);
        if (identityResponse) return response(identityResponse.body, identityResponse.status, identityResponse.headers);
      } catch {
        return response(JSON.stringify({ error_code: 'INTERNAL_ERROR', message: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
        });
      }
    }

    if (url.pathname.startsWith('/api/reports/')) {
      try {
        const reportResponse = await handleReports(request, env);
        if (reportResponse) return reportResponse;
      } catch {
        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store'
        });
      }
    }

    // Fail closed: no route is advertised as migrated until its auth, validation and store layers
    // have been ported. This makes accidental partial deployments visibly incomplete.
    return response(JSON.stringify({ error: 'Route not yet migrated' }), 501, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const startedAt = Date.now();
    let result: Response;
    try {
      result = await handleWorkerRequest(request, env);
    } catch {
      result = response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'
      });
    }
    try {
      const url = new URL(request.url);
      await recordSystemApiRequestOnD1(env.DB, {
        method: request.method.toUpperCase(), path: url.pathname,
        status: result.status, duration_ms: Date.now() - startedAt
      });
    } catch { /* health telemetry must not change the API response */ }
    return result;
  },
  async scheduled(controller: { cron: string }, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    if (env.ANTHROPIC_API_KEY) ctx.waitUntil(runAppCategoryCategorizationOnD1(env.DB, env.ANTHROPIC_API_KEY));
    if (controller.cron === '30 20 * * *') ctx.waitUntil(runDailyDigestFallbackOnD1(env.DB, env));
  }
};
