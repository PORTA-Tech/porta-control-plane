import {afterEach,describe,expect,it,vi} from 'vitest';
import {handleDailyDigest,runDailyDigestFallbackOnD1} from './dailyDigest.js';
import type {D1Database,D1PreparedStatement} from './sentReports.js';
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
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T19:30:00Z'));
  const r=await handleDailyDigest(request({accountId:'acct',machineId:'m',dateLocal:'2026-12-25',trackedSeconds:7200}),{DB:db,PORTA_DEVICE_AUTH_MODE:'log'});
  expect(r?.status).toBe(202);await expect(r?.json()).resolves.toMatchObject({accepted:true,sent:false,reason:'future_date_local'});
 });
});

it('sends a valid digest once and persists its daily stats',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T19:30:00Z'));
 const sql:string[]=[];
 const profile={accountId:'acct-1',displayName:'Test User',firstName:'Test',primaryEmail:'test@example.com',emailVerified:true,status:'active',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-12-23T00:00:00Z'};
 const stmt:D1PreparedStatement={
  bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true,meta:{changes:1}})),
  first:async <T=unknown>()=>{
   const q=sql[sql.length-1]??'';
   if(q.includes('FROM accounts'))return {payload_json:JSON.stringify(profile)} as T;
   if(q.includes('FROM digest_log'))return null;
   if(q.includes('FROM user_history'))return null;
   return null;
  },
  all:async <T=unknown>()=>({success:true,results:[] as T[]})
 };
 const testDb:D1Database={prepare:(q:string)=>{sql.push(q);return stmt;}};
 const fetchMock=vi.fn(async()=>new Response('{}',{status:200}));
 vi.stubGlobal('fetch',fetchMock);
 try{
  const r=await handleDailyDigest(request({accountId:'acct-1',machineId:'machine-1',dateLocal:'2026-12-23',
   trackedSeconds:3600,focusSeconds:2400,focusQualityScore:0.7,longestFocusStreakSeconds:1200}),{
    DB:testDb,PORTA_DEVICE_AUTH_MODE:'log',RESEND_API_KEY:'test-key',PORTA_PUBLIC_BASE_URL:'https://staging.example'
   });
  expect(r?.status).toBe(202);
  await expect(r?.json()).resolves.toMatchObject({accepted:true,sent:true});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(sql.some(q=>q.includes('INSERT INTO daily_digest_claims'))).toBe(true);
  expect(sql.some(q=>q.includes('INSERT INTO digest_log'))).toBe(true);
  expect(sql.some(q=>q.includes('INSERT INTO daily_stats'))).toBe(true);
  expect(sql.some(q=>q.includes('INSERT INTO user_history'))).toBe(true);
 }finally{vi.unstubAllGlobals();}
});

it('runs the fallback for the previous Dubai calendar day',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-23T20:30:00Z'));
 const sql:string[]=[];
 const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true,meta:{changes:0}})),
  first:async <T=unknown>()=>null,all:async <T=unknown>()=>({success:true,results:[] as T[]})};
 const testDb:D1Database={prepare:(q:string)=>{sql.push(q);return stmt;}};
 await expect(runDailyDigestFallbackOnD1(testDb,{DB:testDb},new Date('2026-12-23T20:30:00Z')))
  .resolves.toEqual({sent:0,skipped:0,failed:0});
 expect(sql[0]).toContain('date_local=? AND tracked_seconds>=3600');
});
