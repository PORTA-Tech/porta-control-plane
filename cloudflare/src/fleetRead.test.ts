import { describe, expect, it, vi } from 'vitest';
import { getJoinedMachineSummaryOnD1, listJoinedMachineSummariesOnD1 } from './fleetRead.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
function emptyDb():D1Database{
 const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true})),
  first:async <T=unknown>()=>null as T|null,all:async <T=unknown>()=>({success:true,results:[] as T[]})};
 return {prepare:vi.fn(()=>stmt)};
}
describe('D1 fleet read models',()=>{
 it('returns an empty fleet when no machine summaries exist',async()=>{
  await expect(listJoinedMachineSummariesOnD1(emptyDb())).resolves.toEqual([]);
 });
 it('returns null for an unknown machine id',async()=>{
  await expect(getJoinedMachineSummaryOnD1(emptyDb(),'missing')).resolves.toBeNull();
 });
});
