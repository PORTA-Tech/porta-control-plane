import { describe, expect, it, vi } from 'vitest';
import { appendDigestLogEntryOnD1, appendWeeklyDigestLogEntryOnD1, wasDigestSentForAccountOnD1, wasWeeklyDigestSentForAccountOnD1, claimDailyDigestSendOnD1, finishDailyDigestSendOnD1 } from './digestLogs.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
function dbWithSent(sent:number|null):{db:D1Database;sql:string[]}{
 const sql:string[]=[];
 const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true,meta:{changes:1}})),
  first:async <T=unknown>()=>(sent===null?null:{sent} as T),all:async <T=unknown>()=>({success:true,results:[] as T[]})};
 return {db:{prepare:(q:string)=>{sql.push(q);return stmt;}},sql};
}
describe('D1 digest logs',()=>{
 it('keeps daily and weekly deduplication in separate tables',async()=>{
  const d=dbWithSent(1);
  await appendDigestLogEntryOnD1(d.db,{machineId:'m1',accountId:'a1',dateLocal:'2026-12-22',trackedSeconds:7200,fired:true,failureReason:null,sentAtUtc:'2026-12-23T00:00:00Z'});
  await appendWeeklyDigestLogEntryOnD1(d.db,{machineId:'m1',accountId:'a1',weekEndLocal:'2026-12-20',trackedSeconds:20000,fired:true,failureReason:null,sentAtUtc:'2026-12-21T00:00:00Z'});
  expect(d.sql[0]).toContain('INSERT INTO digest_log');
  expect(d.sql[1]).toContain('INSERT INTO weekly_digest_log');
 });
 it('claims and completes one daily send using the account/date key',async()=>{
  const d=dbWithSent(1);
  await expect(claimDailyDigestSendOnD1(d.db,'a1','2026-12-22','m1',new Date('2026-12-23T00:00:00Z'))).resolves.toBe(true);
  await finishDailyDigestSendOnD1(d.db,'a1','2026-12-22',true,null,new Date('2026-12-23T00:01:00Z'));
  expect(d.sql[0]).toContain('INSERT INTO daily_digest_claims');
  expect(d.sql[0]).toContain("status='pending'");
  expect(d.sql[1]).toContain('UPDATE daily_digest_claims SET status=?');
 });
 it('detects a sent digest at account scope and does not treat missing rows as sent',async()=>{
  const sent=dbWithSent(1),missing=dbWithSent(null);
  await expect(wasDigestSentForAccountOnD1(sent.db,'a1','2026-12-22')).resolves.toBe(true);
  await expect(wasWeeklyDigestSentForAccountOnD1(missing.db,'a1','2026-12-20')).resolves.toBe(false);
 });
});
