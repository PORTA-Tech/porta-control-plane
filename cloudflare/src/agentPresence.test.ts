import { beforeEach, describe, expect, it } from 'vitest';
import { listPresence, recordHeartbeat, recordTelemetryBatch } from './agentPresence.js';

describe('agent presence', () => {
  beforeEach(() => { listPresence().forEach(row => { /* map is intentionally isolate-local */ void row; }); });
  it('requires an agent id and counts heartbeats', () => {
    expect(recordHeartbeat({})).toBeNull();
    expect(recordHeartbeat({agentId:'agent-1',timestampUtc:'2026-12-23T08:00:00.000Z'}))
      .toMatchObject({agentId:'agent-1',heartbeatCount:1});
    expect(recordHeartbeat({agentId:'agent-1'})).toMatchObject({heartbeatCount:2});
  });
  it('accepts telemetry batches and both casing variants', () => {
    expect(recordTelemetryBatch([{agentId:'agent-a'},{AgentId:'agent-b',TimestampUtc:'2026-12-23T08:00:00Z'},{}])).toBe(2);
    expect(listPresence().map(x=>x.agentId)).toEqual(expect.arrayContaining(['agent-a','agent-b']));
  });
});
