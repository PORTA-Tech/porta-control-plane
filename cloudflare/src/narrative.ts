import type { D1Database } from './sentReports.js';
export type NarrativeKind='morning'|'midday'|'eod'|'reply_morning'|'reply_midday'|'reply_eod';
const KINDS:NarrativeKind[]=['morning','midday','eod','reply_morning','reply_midday','reply_eod'];
const CAP=16,MODEL='claude-opus-4-8';
export function isNarrativeKind(v:unknown):v is NarrativeKind{return typeof v==='string'&&KINDS.includes(v as NarrativeKind);}
export function sanitizeNarrativeTasks(value:unknown):Array<{title:string;state:string;plannedSeconds:number;actualSeconds:number}>{
 if(!Array.isArray(value))return [];
 const states=new Set(['done','abandoned','active','pending']);
 return value.filter((x):x is Record<string,unknown>=>!!x&&typeof x==='object')
  .filter(x=>typeof x.title==='string'&&x.title.trim()&&typeof x.state==='string'&&states.has(x.state)&&
   typeof x.plannedSeconds==='number'&&Number.isFinite(x.plannedSeconds)&&x.plannedSeconds>0&&
   typeof x.actualSeconds==='number'&&Number.isFinite(x.actualSeconds)&&x.actualSeconds>=0)
  .slice(0,10).map(x=>({title:(x.title as string).trim().slice(0,80),state:x.state as string,
   plannedSeconds:Math.trunc(x.plannedSeconds as number),actualSeconds:Math.max(0,x.actualSeconds as number)}));
}
function duration(s:number):string{const m=Math.round(Math.max(0,s)/60),h=Math.floor(m/60),r=m%60;return h?(r? h+'h '+r+'m':h+'h'):r+'m';}
function buildFacts(kind:NarrativeKind,s:Record<string,unknown>,enrichment:Record<string,unknown>):string{
 const lines:string[]=[];
 const add=(label:string,key:string)=>{const v=s[key];if(typeof v==='number'&&Number.isFinite(v)&&v>0)lines.push(label+duration(v));};
 if(typeof s.localTimeHHmm==='string')lines.push('Local time: '+s.localTimeHHmm);
 if(typeof s.goalToday==='string'&&s.goalToday.trim())lines.push('Today\'s stated goal: "'+s.goalToday.trim().slice(0,200)+'"');
 if(typeof s.carriedPlan==='string'&&s.carriedPlan.trim()&&!s.goalToday)lines.push('Last night\'s plan: "'+s.carriedPlan.trim().slice(0,200)+'"');
 const tasks=sanitizeNarrativeTasks(s.tasks);
 if(tasks.length){lines.push('Task outcomes:');for(const t of tasks)lines.push(`- "${t.title}" — ${t.state}; planned ${duration(t.plannedSeconds)}, actually worked ${duration(t.actualSeconds)}`);}
 const answer=typeof s.middayAnswer==='string'?s.middayAnswer.trim():'';
 if(['yes','partly','not_yet'].includes(answer))lines.push('Midday answer: '+answer);
 add('Time tracked: ','trackedSeconds');add('Focused: ','focusSeconds');add('Distracting apps/sites: ','distractionSeconds');
 add('Away from computer: ','awaySeconds');add('Longest focus run: ','longestStreakSeconds');
 if(typeof s.focusQualityPct==='number'&&s.focusQualityPct>0)lines.push('Focus quality: '+Math.round(s.focusQualityPct)+'%');
 if(Array.isArray(s.topApps)){const apps=s.topApps.filter((x):x is Record<string,unknown>=>!!x&&typeof x==='object'&&typeof x.label==='string'&&typeof x.seconds==='number').slice(0,3);
  if(apps.length)lines.push('Where time went: '+apps.map(x=>String(x.label).slice(0,40)+' '+duration(x.seconds as number)).join(', '));}
 if(kind==='eod'){if(s.middaySkipped===true)lines.push('Morning goal was set but midday check-in was not answered.');if(s.awayGap===true)lines.push('There was a substantial away stretch today.');}
 if(typeof enrichment.yesterdayGoal==='string'&&enrichment.yesterdayGoal)lines.push('Yesterday\'s goal: "'+enrichment.yesterdayGoal.slice(0,200)+'"');
 if(typeof enrichment.yesterdayFocusSeconds==='number'&&enrichment.yesterdayFocusSeconds>0)lines.push('Yesterday focused: '+duration(enrichment.yesterdayFocusSeconds));
 if(typeof enrichment.daysOfData==='number'&&enrichment.daysOfData>=5){lines.push('Days of history: '+enrichment.daysOfData+'; focus trend: '+String(enrichment.focusTrend??'stable'));}
 if(kind.startsWith('reply_')&&typeof s.userText==='string'&&s.userText.trim())lines.push('Their reply: "'+s.userText.trim().slice(0,500)+'"');
 return lines.join('\n');
}
async function loadEnrichment(db:D1Database,accountId:string,dateLocal:string):Promise<Record<string,unknown>>{
 const [stats,history]=await Promise.all([
  db.prepare('SELECT goal,midday_answer,focus_seconds FROM daily_stats WHERE account_id=? AND date_local<? ORDER BY date_local DESC LIMIT 1').bind(accountId,dateLocal).first<{goal:string|null;midday_answer:string|null;focus_seconds:number}>(),
  db.prepare('SELECT days_of_data,focus_trend FROM user_history WHERE account_id=? LIMIT 1').bind(accountId).first<{days_of_data:number;focus_trend:string}>()
 ]);
 return {...(stats?{yesterdayGoal:stats.goal,yesterdayMiddayAnswer:stats.midday_answer,yesterdayFocusSeconds:stats.focus_seconds}:{}),
  ...(history&&history.days_of_data>=5?{daysOfData:history.days_of_data,focusTrend:history.focus_trend}:{})};
}
export async function buildNarrativeLineOnD1(db:D1Database,apiKey:string,accountId:string,dateLocal:string,kind:NarrativeKind,situation:Record<string,unknown>,fetchImpl:typeof fetch=fetch):Promise<string|null>{
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(accountId))return null;
 const cacheable=!kind.startsWith('reply_');
 if(cacheable){const cached=await db.prepare('SELECT line FROM narrative_line_cache WHERE account_id=? AND date_local=? AND kind=? LIMIT 1').bind(accountId,dateLocal,kind).first<{line:string}>();if(cached?.line)return cached.line;}
 if(!apiKey.trim())return null;
 const account=await db.prepare('SELECT account_id FROM accounts WHERE account_id=? LIMIT 1').bind(accountId).first<{account_id:string}>();if(!account)return null;
 const budget=await db.prepare(`INSERT INTO narrative_daily_budget(account_id,date_local,calls_count) VALUES(?,?,1)
 ON CONFLICT(account_id,date_local) DO UPDATE SET calls_count=narrative_daily_budget.calls_count+1
 WHERE narrative_daily_budget.calls_count<?`).bind(accountId,dateLocal,CAP).run();
 if((budget.meta?.changes??0)===0)return null;
 const enrichment=await loadEnrichment(db,accountId,dateLocal);
 const instructions:Record<NarrativeKind,string>={
  morning:'Write 1-2 short sentences opening the morning check-in around the goal or carried plan. Invite them to confirm today\'s goal.',
  midday:'Write 1-2 short sentences comparing the stated goal with the measured numbers. End by asking whether they got to it.',
  eod:'Write 1-2 short sentences reflecting honestly on the day against the goal. Acknowledge a skipped check-in or away gap. End by asking what one thing is for tomorrow.',
  reply_morning:'Respond in ONE short sentence acknowledging the specific goal and how you will help protect it. No question.',
  reply_midday:'Respond in ONE short supportive sentence grounded in their answer and the measured day numbers.',
  reply_eod:'Respond in ONE short sentence confirming you will bring up their plan tomorrow morning. No question.'
 };
 const facts=buildFacts(kind,situation,enrichment);if(!facts)return null;
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),8000);
 try{
  const res=await fetchImpl('https://api.anthropic.com/v1/messages',{method:'POST',headers:{
   'content-type':'application/json','x-api-key':apiKey,'anthropic-version':'2023-06-01'},
   body:JSON.stringify({model:MODEL,max_tokens:250,system:'You are Ari, a focus assistant speaking in a small desktop card. Every claim must trace to a supplied fact. Never invent numbers. Plain, honest colleague tone. Output only the line itself.\n'+instructions[kind],
    messages:[{role:'user',content:'Here is everything measured or stated. Write the line.\n\n'+facts}]}),signal:controller.signal});
  if(!res.ok)return null;
  const body=await res.json() as {stop_reason?:string;content?:Array<{type?:string;text?:string}>};
  if(body.stop_reason==='refusal')return null;
  const line=(body.content??[]).filter(x=>x.type==='text'&&typeof x.text==='string').map(x=>x.text).join('').trim();
  if(line.length<10||line.length>420)return null;
  if(cacheable)await db.prepare('INSERT INTO narrative_line_cache(account_id,date_local,kind,line,created_at_utc) VALUES(?,?,?,?,?) ON CONFLICT(account_id,date_local,kind) DO NOTHING')
   .bind(accountId,dateLocal,kind,line,new Date().toISOString()).run();
  return line;
 }catch{return null;}finally{clearTimeout(timeout);}
}
