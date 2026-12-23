import { describe, expect, it } from 'vitest';
import { normalizeMachineSummary } from './machineSummaries.js';

function payload(overrides: Record<string, unknown> = {}) {
  return {
    machineId: 'MACHINE-01', machineName: 'ALICE-BOX', userName: 'DOMAIN\\alice',
    agentVersion: '1.2.120', schemaVersion: '1.0.0', policyVersion: 'policy-v2',
    reportedAtUtc: '2026-07-28T12:00:00.000Z', agentRunning: true,
    userSessionConnected: true, activityDetected: true, captureContext: 'UserSession',
    keyboardSignalActive: true, mouseSignalActive: true, backendConnected: true,
    localApiAuthReady: true, dbMigrationFailed: false, focusEpisodeQuality: 0.88,
    focusEpisodeSeconds: 2400, focusEpisodeState: 'keep', attentionSegmentKind: 'focus',
    attentionSegmentSeconds: 0, distractionEpisodeActive: false, distractionEpisodeSeconds: 0,
    taskContinuityScore: 0.88, taskContinuitySeconds: 2400, continuityState: 'keep',
    deepWorkActive: true, pressureLevel: 0.52, pressureConfidence: 0.87,
    overloadLikelihood: 0.34, overloadActive: false, breakNeeded: false,
    calibrationStage: 'calibrated', trustTier: 'high', modelConfidence: 0.87,
    partialData: false, missingMajorChannels: [], ...overrides
  };
}

describe('machine summary normalization', () => {
  it('accepts a valid report and mirrors canonical focus fields to legacy aliases', () => {
    const result = normalizeMachineSummary(payload());
    expect(result).not.toBeNull();
    expect(result).toMatchObject({
      machineId: 'MACHINE-01', focusEpisodeQuality: 0.88,
      taskContinuityScore: 0.88, focusEpisodeState: 'keep', continuityState: 'keep'
    });
  });

  it('rejects reports missing required machine and runtime fields', () => {
    expect(normalizeMachineSummary({ machineId: 'MACHINE-01' })).toBeNull();
  });

  it('does not accept a non-finite focus metric', () => {
    expect(normalizeMachineSummary(payload({ focusEpisodeQuality: Number.NaN, taskContinuityScore: Number.NaN }))).toBeNull();
  });

  it('rejects malformed optional numeric and string DTO fields', () => {
    expect(normalizeMachineSummary(payload({ lastAcceptedInputAgeSeconds: 'unknown' }))).toBeNull();
    expect(normalizeMachineSummary(payload({ userAgentSelfTestState: 42 }))).toBeNull();
  });

  it('falls back from canonical focus fields to legacy continuity fields', () => {
    expect(normalizeMachineSummary(payload({ focusEpisodeQuality: undefined, taskContinuityScore: 0.72,
      focusEpisodeSeconds: undefined, taskContinuitySeconds: 90, focusEpisodeState: undefined,
      continuityState: 'pause' }))).toMatchObject({focusEpisodeQuality:0.72,focusEpisodeSeconds:90,focusEpisodeState:'pause'});
  });

  it('derives focus and attention reason codes and text', () => {
    expect(normalizeMachineSummary(payload({attentionSegmentKind:'away',focusEpisodeState:'reset',attentionSegmentSeconds:125})))
      .toMatchObject({attentionSegmentReasonCode:'away',attentionSegmentReasonText:'Away for 2m 5s.',focusEpisodeReasonCode:'long_break'});
  });

  it('normalizes legacy break action names', () => {
    expect(normalizeMachineSummary(payload({ breakPendingAction: 'stretch_break_suggestion' })))
      .toMatchObject({ breakPendingKind: 'short_break', breakNeeded: true });
  });
});
