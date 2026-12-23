import { describe,expect,it,vi } from 'vitest';
import { recordMessageShownOnD1,wasMessageShownRecentlyOnD1 } from './messageRotation.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
function mockDb(shown:number|null){
 const queries:string[]=[];
 const statement:D1PreparedStatement={bind:vi.fn(()=>statement),run:vi.fn(async()=>({success:true})),
  first:async <T=unknown>()=>(shown===null?null:{shown} as T),all:async <T=unknown>()=>({success:true,results:[] as T[]})};
 const db:D1Database={prepare:(sql:string)=>{queries.push(sql);return statement;}};
 return {db,queries};
}
describe('D1 digest message rotation',()=>{
 it('checks the seven-day window for the same account and message key',async()=>{
  const m=mockDb(1);
  await expect(wasMessageShownRecentlyOnD1(m.db,'account-1','digest:A:t0',new Date('2026-12-23T00:00:00Z'))).resolves.toBe(true);
  expect(m.queries[0]).toContain('shown_at_utc>?');
 });
 it('returns false when no recent record exists',async()=>{
  const m=mockDb(null);
  await expect(wasMessageShownRecentlyOnD1(m.db,'account-1','digest:A:t0')).resolves.toBe(false);
 });
 it('purges expired rows and upserts the selected template timestamp',async()=>{
  const m=mockDb(null);
  await recordMessageShownOnD1(m.db,'account-1','digest:A:t1',new Date('2026-12-23T00:00:00Z'));
  expect(m.queries).toHaveLength(2);
  expect(m.queries[0]).toContain('DELETE FROM message_rotation');
  expect(m.queries[1]).toContain('ON CONFLICT(account_id,message_key)');
 });
});
