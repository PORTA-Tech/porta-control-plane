import { describe, expect, it, vi } from 'vitest';
import worker from '../worker.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

function makeDb(html: string | null): D1Database {
  const stmt: D1PreparedStatement = {
    bind: vi.fn(() => stmt),
    run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })),
    first: vi.fn(async () => html as never),
    all: vi.fn(async () => ({ success: true, results: [] }))
  };
  return { prepare: vi.fn(() => stmt) };
}

describe('Cloudflare Worker entry point', () => {
  it('serves a no-store health response', async () => {
    const result = await worker.fetch(
      new Request('https://staging.example/health'),
      { DB: makeDb(null) }
    );

    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, runtime: 'cloudflare-workers' });
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('serves the stored frozen report HTML with restrictive headers', async () => {
    const result = await worker.fetch(
      new Request('https://staging.example/r/' + 't'.repeat(43)),
      { DB: makeDb('<!doctype html><html>report</html>') }
    );

    expect(result.status).toBe(200);
    expect(await result.text()).toContain('<html>report</html>');
    expect(result.headers.get('x-robots-tag')).toContain('noindex');
    expect(result.headers.get('referrer-policy')).toBe('no-referrer');
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(result.headers.get('content-security-policy')).toContain("form-action 'none'");
  });

  it('returns the same 404 for a missing report token', async () => {
    const result = await worker.fetch(
      new Request('https://staging.example/r/' + 'x'.repeat(43)),
      { DB: makeDb(null) }
    );

    expect(result.status).toBe(404);
    expect(await result.text()).toContain('This report link is not valid.');
  });

  it('fails closed for routes that have not yet been migrated', async () => {
    const result = await worker.fetch(
      new Request('https://staging.example/api/agent/not-yet-ported', { method: 'POST' }),
      { DB: makeDb(null) }
    );

    expect(result.status).toBe(501);
    expect(await result.json()).toMatchObject({ error: 'Route not yet migrated' });
  });

  it('returns 503 rather than leaking a database error', async () => {
    const db: D1Database = {
      prepare: () => {
        throw new Error('sensitive database detail');
      }
    };
    const result = await worker.fetch(
      new Request('https://staging.example/r/' + 't'.repeat(43)),
      { DB: db }
    );

    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain('sensitive database detail');
  });
});
