import { describe, expect, it } from 'vitest';
import { parseCategoryReply } from './appCategoryWorker.js';
describe('scheduled app category worker',()=>{
 it('accepts only requested tokens and known categories',()=>{
  expect(parseCategoryReply('{"linear":"Development","other":"Gaming","figma":"Invalid"}',['linear','figma']))
   .toEqual({linear:'Development'});
 });
 it('tolerates a fenced JSON reply but rejects malformed output',()=>{
  expect(parseCategoryReply('```json\n{"notion":"Productivity"}\n```',['notion']))
   .toEqual({notion:'Productivity'});
  expect(parseCategoryReply('not JSON',['notion'])).toEqual({});
 });
});
