#!/usr/bin/env node
/**
 * Read-only smoke checks for a deployed Reporta staging Worker.
 * Requires REPORTA_STAGING_BASE_URL; no credentials or writes are performed.
 */
const base = process.env.REPORTA_STAGING_BASE_URL?.trim();
if (!base) throw new Error('Set REPORTA_STAGING_BASE_URL to the deployed staging Worker URL.');
const url = new URL(base);
if (url.protocol !== 'https:' || !url.hostname.includes('workers.dev') || !/staging/i.test(url.hostname)) {
  throw new Error('Refusing smoke test: URL must be HTTPS, on workers.dev, and clearly named staging.');
}
const origin = url.origin;
async function request(path) {
  const response = await fetch(new URL(path, origin), {
    method: 'GET',
    redirect: 'manual',
    headers: { 'Accept': 'application/json,text/html' },
    signal: AbortSignal.timeout(12_000)
  });
  return response;
}
const health = await request('/health');
if (health.status !== 200) throw new Error(`Worker health failed: HTTP ${health.status}`);
const body = await health.json();
if (body.ok !== true || body.runtime !== 'cloudflare-workers') {
  throw new Error('Unexpected Worker health response.');
}
process.stdout.write('Worker health endpoint passed.\n');

const protectedHealth = await request('/v1/system/health');
if (![401, 403].includes(protectedHealth.status)) {
  throw new Error(`Protected system-health route did not enforce authentication (HTTP ${protectedHealth.status}).`);
}
process.stdout.write('Operator route is present and rejects unauthenticated access.\n');

const missingReport = await request('/r/__reporta_staging_smoke_probe_not_a_real_token__');
if (missingReport.status !== 404) {
  throw new Error(`Public report lookup did not return 404 for an unknown token (HTTP ${missingReport.status}); D1 binding/route may be unhealthy.`);
}
process.stdout.write('Public report lookup reached the Worker/D1 path and returned the expected not-found response.\n');
process.stdout.write('Read-only staging smoke checks passed. No data was created or changed.\n');
