import { describe, expect, it, vi } from 'vitest';
import { recordHeartbeatOnD1, recordTelemetryBatchOnD1, listPresenceOnD1, type AgentPresence } from './agentPresence.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
function makeDb():{db:D1Database;sql:string[]}{
 const sql:string[]=[];
 const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true})),
  first:async <T=unknown>()=>({agentId:'agent-1',lastHeartbeatUtc:'2026-12-23T08:00:00.000Z',heartbeatCount:1,
   configSeq:0,configVersion:'',signatureValidity:false} as T),
  all:async <T=unknown>()=>({success:true,results:[{agentId:'agent-1',lastHeartbeatUtc:'2026-12-23T08:00:00.000Z',heartbeatCount:1,
   configSeq:0,configVersion:'',signatureValidity:false}] as T[]})};
 const db:D1Database={prepare:(q:string)=>{sql.push(q);return stmt;}};
 return {db,sql};
}
describe('D1 agent presence',()=>{
 it('validates and atomically increments a heartbeat counter',async()=>{
  const {db,sql}=makeDb();
  expect(await recordHeartbeatOnD1(db,{})).toBeNull();
  const row=await recordHeartbeatOnD1(db,{agentId:' agent-1 ',timestampUtc:'2026-12-23T08:00:00Z'});
  expect(row?.heartbeatCount).toBe(1);
  expect(sql[0]).toContain('heartbeat_count=agent_presence.heartbeat_count+1');
 });
 it('upserts telemetry records using both casing variants',async()=>{
  const {db}=makeDb();
  expect(await recordTelemetryBatchOnD1(db,[{agentId:'agent-1'},{AgentId:'agent-2',TimestampUtc:'2026-12-23T08:00:00Z'},{}])).toBe(2);
 });
 it('lists durable presence rows from D1',async()=>{
  const {db}=makeDb();
  await expect(listPresenceOnD1(db)).resolves.toHaveLength(1);
 });
});
