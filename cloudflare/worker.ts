import { getReportPageByToken, type D1Database } from './src/sentReports.js';
import { parseDeviceRegistrationRequest, registerDeviceOnD1 } from './src/deviceIdentity.js';

interface Env {
  DB: D1Database;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();

    if (method === 'POST' && url.pathname === '/api/device/register') {\n      let body: unknown;\n      try { body = await request.json(); } catch { body = null; }\n      const payload = parseDeviceRegistrationRequest(body);\n      if (!payload) {\n        return response(JSON.stringify({ error_code: 'VALIDATION_ERROR', message: 'Invalid device registration payload.' }), 400, {\n          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'\n        });\n      }\n      try {\n        const result = await registerDeviceOnD1({\n          db: env.DB, payload,\n          sourceIp: request.headers.get('cf-connecting-ip'),\n          userAgent: request.headers.get('user-agent')\n        });\n        return response(JSON.stringify(result.deviceSecret\n          ? { ...result.value, deviceSecret: result.deviceSecret }\n          : result.value), 200, {\n          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'\n        });\n      } catch {\n        return response(JSON.stringify({ error: 'Service temporarily unavailable' }), 503, {\n          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'\n        });\n      }\n    }\n\n    if (method === 'GET' && url.pathname === '/health') {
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

    // Fail closed: no route is advertised as migrated until its auth, validation and store layers
    // have been ported. This makes accidental partial deployments visibly incomplete.
    return response(JSON.stringify({ error: 'Route not yet migrated' }), 501, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    });
  }
};
