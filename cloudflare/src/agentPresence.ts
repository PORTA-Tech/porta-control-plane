import type { D1Database } from './sentReports.js';
export interface AgentPresence {
 agentId:string;lastHeartbeatUtc:string;heartbeatCount:number;lastNote?:string;
 configSeq:number;configVersion:string;signatureValidity:boolean;
}
function readString(p:Record<string,unknown>,...keys:string[]):string|undefined{
 for(const key of keys){const v=p[key];if(typeof v==='string'&&v.trim())return v.trim();}return undefined;
}
export async function recordHeartbeatOnD1(db:D1Database,payload:unknown):Promise<AgentPresence|null>{
 const p=payload&&typeof payload==='object'?payload as Record<string,unknown>:{};
 const agentId=readString(p,'agentId');if(!agentId)return null;
 const raw=typeof p.timestampUtc==='string'?p.timestampUtc:undefined;
 const parsed=raw?Date.parse(raw):NaN,stamp=Number.isFinite(parsed)?new Date(parsed).toISOString():new Date().toISOString();
 const note=typeof p.note==='string'&&p.note.length>0?p.note:null;
 const row=await db.prepare(`INSERT INTO agent_presence(agent_id,last_heartbeat_utc,heartbeat_count,last_note,config_seq,config_version,signature_validity,updated_at_utc)
 VALUES(?,?,1,?,0,'',0,?)
 ON CONFLICT(agent_id) DO UPDATE SET last_heartbeat_utc=excluded.last_heartbeat_utc,
 heartbeat_count=agent_presence.heartbeat_count+1,last_note=COALESCE(excluded.last_note,agent_presence.last_note),
 updated_at_utc=excluded.updated_at_utc
 RETURNING agent_id AS agentId,last_heartbeat_utc AS lastHeartbeatUtc,heartbeat_count AS heartbeatCount,
 last_note AS lastNote,config_seq AS configSeq,config_version AS configVersion,signature_validity AS signatureValidity`)
 .bind(agentId,stamp,note,new Date().toISOString()).first<AgentPresence>();
 return row??null;
}
export async function recordTelemetryBatchOnD1(db:D1Database,batch:unknown):Promise<number>{
 if(!Array.isArray(batch))return 0;let count=0;
 for(const item of batch){
  if(!item||typeof item!=='object')continue;
  const p=item as Record<string,unknown>,agentId=readString(p,'agentId','AgentId');if(!agentId)continue;
  const timestampUtc=readString(p,'timestampUtc','TimestampUtc');
  await recordHeartbeatOnD1(db,{agentId,note:'telemetry',...(timestampUtc?{timestampUtc}:{})});count++;
 }
 return count;
}
export async function listPresenceOnD1(db:D1Database):Promise<AgentPresence[]>{
 const result=await db.prepare(`SELECT agent_id AS agentId,last_heartbeat_utc AS lastHeartbeatUtc,heartbeat_count AS heartbeatCount,
 last_note AS lastNote,config_seq AS configSeq,config_version AS configVersion,signature_validity AS signatureValidity
 FROM agent_presence ORDER BY last_heartbeat_utc DESC`).all<AgentPresence>();
 return result.results??[];
}
