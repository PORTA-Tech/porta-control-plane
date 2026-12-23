import { describe, expect, it, vi } from 'vitest';
import { listUptimeSamplesOnD1 } from './machineUptime.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
describe('D1 uptime history', () => {
  it('reads ordered machine samples and normalizes SQLite booleans', async () => {
    const statement = {
      bind: vi.fn(() => statement), run: vi.fn(async () => ({ success: true })),
      first: vi.fn(async () => null),
      all: vi.fn(async () => ({ success: true, results: [{
        machine_id: 'machine-1', sampled_at_utc: '2026-12-23T08:00:00.000Z',
        agent_running: 1, user_session_connected: 0, activity_detected: true
      }] }))
    } as unknown as D1PreparedStatement;
    const db = { prepare: vi.fn(() => statement) } as unknown as D1Database;
    await expect(listUptimeSamplesOnD1(db, 'machine-1', '2026-12-22T00:00:00.000Z')).resolves.toEqual([{
      machineId: 'machine-1', sampledAtUtc: '2026-12-23T08:00:00.000Z',
      agentRunning: true, userSessionConnected: false, activityDetected: true
    }]);
    expect(statement.bind).toHaveBeenCalledWith('machine-1', '2026-12-22T00:00:00.000Z');
  });
});
