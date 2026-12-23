export interface AgentPresence {
  agentId: string; lastHeartbeatUtc: string; heartbeatCount: number;
  lastNote?: string; configSeq: number; configVersion: string; signatureValidity: boolean;
}
const presence = new Map<string, AgentPresence>();
export function recordHeartbeat(payload: unknown): AgentPresence | null {
  const p = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const agentId = typeof p.agentId === 'string' ? p.agentId.trim() : '';
  if (!agentId) return null;
  const parsed = typeof p.timestampUtc === 'string' ? Date.parse(p.timestampUtc) : NaN;
  const existing = presence.get(agentId);
  const record: AgentPresence = {
    agentId,
    lastHeartbeatUtc: Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString(),
    heartbeatCount: (existing?.heartbeatCount ?? 0) + 1,
    configSeq: 0, configVersion: '', signatureValidity: false,
    ...(typeof p.note === 'string' && p.note.length > 0 ? {lastNote:p.note} : {})
  };
  presence.set(agentId,record);
  return record;
}
function readString(p:Record<string,unknown>,...keys:string[]):string|undefined {
  for(const key of keys){const v=p[key];if(typeof v==='string'&&v.trim())return v.trim();}
  return undefined;
}
export function recordTelemetryBatch(batch:unknown):number {
  if(!Array.isArray(batch))return 0;
  let count=0;
  for(const item of batch){
    if(!item||typeof item!=='object')continue;
    const p=item as Record<string,unknown>;
    const agentId=readString(p,'agentId','AgentId');
    if(!agentId)continue;
    const timestampUtc=readString(p,'timestampUtc','TimestampUtc');
    recordHeartbeat({agentId,note:'telemetry',...(timestampUtc?{timestampUtc}:{})});
    count++;
  }
  return count;
}
export function listPresence():AgentPresence[]{return Array.from(presence.values());}

export function clearPresenceForTests():void{presence.clear();}
