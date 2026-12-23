import { describe, expect, it, vi } from 'vitest';
import { normalizeGoalText, normalizeMiddayAnswer, upsertDailyStatsOnD1, listDailyStatsForAccountOnD1 } from './dailyStats.js';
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
  it('reads daily stats with normalized JSON columns and bounded date history',async()=>{
    const all=vi.fn(async ()=>({success:true,results:[{
      account_id:'account-1',date_local:'2026-12-22',day_of_week:2,tracked_seconds:3600,focus_seconds:1800,
      focus_pct:50,focus_score:80,longest_streak_seconds:600,distraction_seconds:300,distraction_count:2,
      avg_distraction_duration_seconds:150,context_switch_count:3,overload_events:1,breaks_taken:1,
      breaks_suggested:2,social_media_loops:1,social_media_seconds:120,away_seconds:60,pressure_avg_pct:22,
      first_focus_utc:null,peak_pressure_utc:null,most_distracted_hour:14,top_apps:'[{"label":"browser","seconds":120,"category":2}]',
      goal:'Ship',midday_answer:'yes',labels_today:2,labels_this_week:4,labels_by_target:'[{"target":"task","count":2,"net":1}]',
      prompts_shown_today:3,prompts_answered_today:2,prompts_shown_week:5,prompts_answered_week:4
    }]})) as unknown as D1PreparedStatement['all'];
    const statement:D1PreparedStatement={bind:vi.fn(()=>statement),run:vi.fn(async()=>({success:true})),
      first:vi.fn(async()=>null),all};
    const db:D1Database={prepare:vi.fn(()=>statement)};
    const [row]=await listDailyStatsForAccountOnD1(db,'account-1',120);
    expect(row).toMatchObject({accountId:'account-1',dateLocal:'2026-12-22',focusPct:50,goal:'Ship',
      topApps:[{label:'browser',category:2}],labelsByTarget:[{target:'task',count:2,net:1}],promptsAnsweredThisWeek:4});
    expect(statement.bind).toHaveBeenCalledWith('account-1',90);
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
