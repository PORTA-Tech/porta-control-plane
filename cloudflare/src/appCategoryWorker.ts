import type { D1Database } from './sentReports.js';
import { APP_CATEGORY_NAMES, listPendingCategories, upsertResolvedCategories, type AppCategoryName } from './appCategoryLabelStore.js';
const MODEL='claude-haiku-4-5-20251001',BATCH=50,DAILY_CAP=200;
export function parseCategoryReply(text:string,requested:string[]):Record<string,AppCategoryName>{
 const start=text.indexOf('{'),end=text.lastIndexOf('}'),out:Record<string,AppCategoryName>={};
 if(start<0||end<=start)return out;let parsed:unknown;
 try{parsed=JSON.parse(text.slice(start,end+1));}catch{return out;}
 if(!parsed||typeof parsed!=='object')return out;
 const set=new Set(requested);
 for(const [token,value] of Object.entries(parsed as Record<string,unknown>))
  if(set.has(token)&&typeof value==='string'&&(APP_CATEGORY_NAMES as readonly string[]).includes(value))out[token]=value as AppCategoryName;
 return out;
}
export async function runAppCategoryCategorizationOnD1(db:D1Database,apiKey:string,fetchImpl:typeof fetch=fetch):Promise<number>{
 if(!apiKey.trim())return 0;
 const pending=await listPendingCategories(db,BATCH);if(!pending.length)return 0;
 const today=new Date().toISOString().slice(0,10);
 const budget=await db.prepare(`INSERT INTO app_category_worker_state(state_key,day_key,calls_today)
 VALUES('daily',?,1) ON CONFLICT(state_key) DO UPDATE SET
 calls_today=CASE WHEN app_category_worker_state.day_key=excluded.day_key THEN app_category_worker_state.calls_today+1 ELSE 1 END,
 day_key=excluded.day_key
 WHERE app_category_worker_state.day_key<>excluded.day_key OR app_category_worker_state.calls_today<?`)
 .bind(today,DAILY_CAP).run();
 if((budget.meta?.changes??0)===0)return 0;
 const prompt=[
  'Classify each software or website identity token into exactly one category.',
  'Allowed categories: '+APP_CATEGORY_NAMES.join(', ')+'.',
  'Development=coding tools; Productivity=work/docs/notes/design; Communication=chat/email/meetings;',
  'SocialMedia=social feeds; Entertainment=video/music/streaming; Gaming=game itself; GamingLauncher=game store/launcher.',
  'Use Unknown only if genuinely unclassifiable. Return ONLY a JSON object mapping each token to a category.',
  'Tokens:',JSON.stringify(pending)
 ].join('\n');
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20_000);
 try{
  const response=await fetchImpl('https://api.anthropic.com/v1/messages',{method:'POST',
   headers:{'content-type':'application/json','x-api-key':apiKey,'anthropic-version':'2023-06-01'},
   body:JSON.stringify({model:MODEL,max_tokens:1024,temperature:0,
    system:'You are a precise classifier. Output only one JSON object and no prose.',
    messages:[{role:'user',content:prompt}]}),signal:controller.signal});
  if(!response.ok)return 0;
  const body=await response.json() as {content?:Array<{type?:string;text?:string}>};
  const text=body.content?.find(x=>x.type==='text'&&typeof x.text==='string')?.text??'';
  const mappings=parseCategoryReply(text,pending);
  const resolved=Object.entries(mappings).map(([token,category])=>({token,category,source:'llm' as const,modelVer:MODEL}));
  if(resolved.length)await upsertResolvedCategories(db,resolved);
  return resolved.length;
 }catch{return 0;}finally{clearTimeout(timeout);}
}
