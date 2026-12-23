import type { D1Database } from './sentReports.js';
export interface UptimeSampleOnD1 {
  machineId: string; sampledAtUtc: string; agentRunning: boolean;
  userSessionConnected: boolean; activityDetected: boolean;
}
export async function listUptimeSamplesOnD1(db: D1Database, machineId: string, sinceUtc: string): Promise<UptimeSampleOnD1[]> {
  const result = await db.prepare(`SELECT machine_id, sampled_at_utc, agent_running, user_session_connected, activity_detected
    FROM machine_uptime_samples WHERE machine_id = ? AND sampled_at_utc >= ? ORDER BY sampled_at_utc ASC`)
    .bind(machineId, sinceUtc).all<Record<string, unknown>>();
  return (result.results ?? []).map(row => ({
    machineId: String(row.machine_id ?? machineId), sampledAtUtc: String(row.sampled_at_utc ?? ''),
    agentRunning: row.agent_running === 1 || row.agent_running === true,
    userSessionConnected: row.user_session_connected === 1 || row.user_session_connected === true,
    activityDetected: row.activity_detected === 1 || row.activity_detected === true
  }));
}
