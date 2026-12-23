import { describe, expect, it, vi } from 'vitest';
import { recomputeUserHistoryOnD1 } from './userHistory.js';
import type { D1Database, D1PreparedStatement } from './sentReports.js';
describe('D1 user history recomputation',()=>{
 it('writes a zero-data baseline for a new account',async()=>{
  const bind=vi.fn();
  const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true})),
   first:vi.fn(async()=>null),all:vi.fn(async <T=unknown>()=>({success:true,results:[] as T[]}))};
  const db:D1Database={prepare:vi.fn(()=>stmt)};
  const result=await recomputeUserHistoryOnD1(db,'acct-new');
  expect(result.daysOfData).toBe(0);
  expect(result.focusTrend).toBe('stable');
  expect(db.prepare).toHaveBeenCalledTimes(2);
  expect(bind).not.toHaveBeenCalled();
 });
 it('computes averages and personal bests from daily rows',async()=>{
  const rows=[
   {date_local:new Date().toISOString().slice(0,10),day_of_week:new Date().getUTCDay(),tracked_seconds:7200,focus_seconds:3600,focus_pct:50,focus_score:80,longest_streak_seconds:1800,pressure_avg_pct:20,distraction_count:2,avg_distraction_duration_seconds:60,context_switch_count:3,breaks_taken:1,breaks_suggested:2,most_distracted_hour:14,first_focus_utc:'2026-12-23T08:00:00.000Z'}
  ];
  const statements:D1PreparedStatement[]=[];
  const db:D1Database={prepare:vi.fn(()=>{const s:D1PreparedStatement={bind:vi.fn(()=>s),run:vi.fn(async()=>({success:true})),first:vi.fn(async()=>null),all:vi.fn(async <T=unknown>()=>({success:true,results:rows as T[]}))};statements.push(s);return s;})};
  const result=await recomputeUserHistoryOnD1(db,'acct-1');
  expect(result.daysOfData).toBe(1);
  expect(result.avgTrackedMin).toBe(120);
  expect(result.bestFocusScore).toBe(80);
  expect(statements).toHaveLength(2);
 });
});
