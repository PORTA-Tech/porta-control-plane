import { describe, expect, it, vi } from 'vitest';
import { normalizeGoalText, normalizeMiddayAnswer, upsertDailyStatsOnD1 } from './dailyStats.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';

function dbMock():D1Database {
  const statement:D1PreparedStatement={bind:vi.fn(()=>statement),run:vi.fn(async()=>({success:true,meta:{changes:1}})),
    first:vi.fn(async()=>null),all:vi.fn(async()=>({success:true,results:[]}))};
  return {prepare:vi.fn(()=>statement)};
}
describe('daily statistics D1 port',()=>{
  it('normalizes goal text and closed-set midday answers',()=>{
    expect(normalizeGoalText('  Finish proposal  ')).toBe('Finish proposal');
    expect(normalizeGoalText('  ')).toBeNull();
    expect(normalizeGoalText('x'.repeat(240))).toHaveLength(200);
    expect(normalizeMiddayAnswer('PARTLY')).toBe('partly');
    expect(normalizeMiddayAnswer('maybe')).toBeNull();
  });
  it('rejects invalid dates before writing',async()=>{
    expect(await upsertDailyStatsOnD1(dbMock(),'account-1',{dateLocal:'yesterday'})).toBe(false);
  });
  it('writes daily stats and JSON-safe coarse app/label data',async()=>{
    const db=dbMock();
    expect(await upsertDailyStatsOnD1(db,'account-1',{
      dateLocal:'2026-12-22',trackedSeconds:3600,focusSeconds:1800,focusQualityScore:.8,
      topApps:[{label:' browser ',seconds:120,category:2},{label:'',seconds:10}],
      labelsByTarget:[{target:'task',count:2,net:1}],goal:'Ship the work',middayAnswer:'yes'
    })).toBe(true);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(account_id,date_local)'));
  });
});
