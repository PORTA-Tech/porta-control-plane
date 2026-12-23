import { describe, expect, it, vi } from 'vitest';
import { normalizeCategoryToken, queueUnknownCategories, getKnownCategories, upsertResolvedCategories } from './appCategoryLabelStore.js';
import type { D1Database,D1PreparedStatement } from './sentReports.js';
describe('D1 app category labels',()=>{
 it('accepts only coarse safe tokens',()=>{
  expect(normalizeCategoryToken('  Linear ')).toBe('linear');
  expect(normalizeCategoryToken('https://example.com/path')).toBeNull();
  expect(normalizeCategoryToken('x'.repeat(65))).toBeNull();
 });
 it('queues unique tokens and reports only newly inserted rows',async()=>{
  let changes=0;
  const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true,meta:{changes:++changes===1?1:0}})),
   first:vi.fn(async()=>null),all:vi.fn(async <T=unknown>()=>({success:true,results:[] as T[]}))};
  const db:D1Database={prepare:vi.fn(()=>stmt)};
  expect(await queueUnknownCategories(db,['Linear','linear','Notion','https://bad/path'])).toEqual(['linear']);
 });
 it('returns known non-pending mappings and preserves operator overrides',async()=>{
  const calls:string[]=[];
  const stmt:D1PreparedStatement={bind:vi.fn(()=>stmt),run:vi.fn(async()=>({success:true})),
   first:vi.fn(async()=>null),all:vi.fn(async <T=unknown>()=>({success:true,results:[{token:'linear',category:'Development'}] as T[]}))};
  const db:D1Database={prepare:vi.fn((sql:string)=>{calls.push(sql);return stmt;})};
  await expect(getKnownCategories(db,['linear'])).resolves.toEqual({linear:'Development'});
  await upsertResolvedCategories(db,[{token:'linear',category:'Productivity',source:'llm'}]);
  expect(calls[1]).toContain("app_category_labels.source <> 'override'");
 });
});
