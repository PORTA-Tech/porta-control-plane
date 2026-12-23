import {afterEach,describe,expect,it,vi} from 'vitest';
import {handleDailyDigest} from './dailyDigest.js';
import type {D1Database} from './sentReports.js';
const db:D1Database={prepare:()=>{throw new Error('database should not be queried for rejected requests');}};
function request(body:Record<string,unknown>){return new Request('https://staging.example/api/agent/daily-digest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});}
afterEach(()=>vi.useRealTimers());
describe('daily digest request guards',()=>{
 it('rejects malformed local dates before touching account or email data',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T08:00:00Z'));
  const r=await handleDailyDigest(request({accountId:'acct',dateLocal:'2026-2-3'}),{DB:db,PORTA_DEVICE_AUTH_MODE:'log'});
  expect(r?.status).toBe(400);await expect(r?.json()).resolves.toMatchObject({error:'dateLocal must be YYYY-MM-DD'});
 });
 it('rejects sends outside the production agent send window',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T08:00:00Z'));
  const r=await handleDailyDigest(request({accountId:'acct',machineId:'m',dateLocal:'2026-12-22',trackedSeconds:7200}),{DB:db,PORTA_DEVICE_AUTH_MODE:'log'});
  expect(r?.status).toBe(202);await expect(r?.json()).resolves.toMatchObject({accepted:true,sent:false,reason:'outside_send_window'});
 });
 it('rejects a Dubai-future date without creating a send record',async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T18:00:00Z'));
  const r=await handleDailyDigest(request({accountId:'acct',machineId:'m',dateLocal:'2026-12-24',trackedSeconds:7200}),{DB:db,PORTA_DEVICE_AUTH_MODE:'log'});
  expect(r?.status).toBe(202);await expect(r?.json()).resolves.toMatchObject({accepted:true,sent:false,reason:'future_date_local'});
 });
});
