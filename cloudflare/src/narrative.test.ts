import { describe, expect, it, vi } from 'vitest';
import { buildNarrativeLineOnD1, isNarrativeKind, sanitizeNarrativeTasks } from './narrative.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
describe('Worker narrative service',()=>{
 it('accepts only the six supported narrative moments',()=>{
  expect(isNarrativeKind('morning')).toBe(true);expect(isNarrativeKind('admin')).toBe(false);
 });
 it('sanitizes user-authored task titles and limits task count',()=>{
  const tasks=sanitizeNarrativeTasks(Array.from({length:12},(_,i)=>({title:'  Task '+i+'  ',state:'done',plannedSeconds:60,actualSeconds:30})));
  expect(tasks).toHaveLength(10);expect(tasks[0]?.title).toBe('Task 0');
  expect(sanitizeNarrativeTasks([{title:'x',state:'unknown',plannedSeconds:1,actualSeconds:0}])).toEqual([]);
 });
 it('fails soft when the Anthropic key is not configured',async()=>{
  const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true})),
   first:async <T=unknown>()=>null as T|null,all:async <T=unknown>()=>({success:true,results:[] as T[]})};
  const db:D1Database={prepare:vi.fn(()=>stmt)};
  await expect(buildNarrativeLineOnD1(db,'','acct','2026-12-23','morning',{})).resolves.toBeNull();
 });
});
