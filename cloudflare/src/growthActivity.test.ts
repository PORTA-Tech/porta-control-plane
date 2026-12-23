import { describe, expect, it } from 'vitest';
import { hasTrustworthySummaryActivity } from './growthActivity.js';
import type { MachineSummary } from './machineSummaries.js';
function report(overrides:Record<string,unknown>={}):MachineSummary{
 return {agentVersion:'1.2.81',activityDetected:false,lastAcceptedInputAgeSeconds:10,...overrides} as unknown as MachineSummary;
}
describe('machine summary growth activity trust',()=>{
 it('trusts the instantaneous activity flag on all agent versions',()=>{
  expect(hasTrustworthySummaryActivity(report({agentVersion:'1.0.0',activityDetected:true}))).toBe(true);
 });
 it('does not trust synthetic activity ages from older agents',()=>{
  expect(hasTrustworthySummaryActivity(report({agentVersion:'1.2.81'}))).toBe(false);
 });
 it('trusts recent accepted input from version 1.2.82 onward',()=>{
  expect(hasTrustworthySummaryActivity(report({agentVersion:'1.2.82'}))).toBe(true);
  expect(hasTrustworthySummaryActivity(report({agentVersion:'1.2.82',lastAcceptedInputAgeSeconds:3600}))).toBe(false);
 });
});
