import type { D1Database } from './sentReports.js';
export const APP_CATEGORY_NAMES=['Unknown','Entertainment','Communication','SocialMedia','Gaming','Development','Productivity','GamingLauncher'] as const;
export type AppCategoryName=typeof APP_CATEGORY_NAMES[number];
export type AppCategorySource='override'|'curated'|'llm'|'pending';
export interface AppCategoryLabel{token:string;category:AppCategoryName;source:AppCategorySource;modelVer:string|null;createdAt:string;updatedAt:string;}
export function isAppCategoryName(v:unknown):v is AppCategoryName{return typeof v==='string'&&(APP_CATEGORY_NAMES as readonly string[]).includes(v);}
export function normalizeCategoryToken(raw:unknown):string|null{
 if(typeof raw!=='string')return null;const v=raw.trim().toLowerCase();
 return v.length>0&&v.length<=64&&/^[a-z0-9-]+$/.test(v)?v:null;
}
function category(v:unknown):AppCategoryName{return isAppCategoryName(v)?v:'Unknown';}
function source(v:unknown):AppCategorySource{return ['override','curated','llm','pending'].includes(String(v))?v as AppCategorySource:'llm';}
function mapRow(r:{token:string;category:string;source:string;model_ver:string|null;created_at:string;updated_at:string}):AppCategoryLabel{
 return {token:r.token,category:category(r.category),source:source(r.source),modelVer:r.model_ver??null,
  createdAt:new Date(r.created_at).toISOString(),updatedAt:new Date(r.updated_at).toISOString()};
}
function uniqueTokens(tokens:string[]):string[]{return [...new Set(tokens.map(normalizeCategoryToken).filter((x):x is string=>x!==null))];}
export async function getKnownCategories(db:D1Database,tokens:string[]):Promise<Record<string,AppCategoryName>>{
 const clean=uniqueTokens(tokens);const out:Record<string,AppCategoryName>={};if(!clean.length)return out;
 const placeholders=clean.map(()=>'?').join(',');
 const result=await db.prepare(`SELECT token,category FROM app_category_labels WHERE token IN (${placeholders}) AND source <> 'pending'`).bind(...clean).all<{token:string;category:string}>();
 for(const r of result.results??[])out[r.token]=category(r.category);return out;
}
export async function queueUnknownCategories(db:D1Database,tokens:string[]):Promise<string[]>{
 const clean=uniqueTokens(tokens);if(!clean.length)return [];
 const now=new Date().toISOString(),queued:string[]=[];
 for(const token of clean){
  const result=await db.prepare(`INSERT OR IGNORE INTO app_category_labels(token,category,source,model_ver,created_at,updated_at) VALUES(?,'Unknown','pending',NULL,?,?)`).bind(token,now,now).run();
  if((result.meta?.changes??0)>0)queued.push(token);
 }
 return queued;
}
export async function listPendingCategories(db:D1Database,limit=50):Promise<string[]>{
 const capped=Math.max(1,Math.min(Math.trunc(limit)||50,200));
 const result=await db.prepare(`SELECT token FROM app_category_labels WHERE source='pending' ORDER BY created_at ASC LIMIT ?`).bind(capped).all<{token:string}>();
 return (result.results??[]).map(r=>r.token);
}
export async function upsertResolvedCategories(db:D1Database,labels:Array<{token:string;category:AppCategoryName;source:Exclude<AppCategorySource,'pending'>;modelVer?:string|null}>):Promise<void>{
 const now=new Date().toISOString();
 for(const label of labels){
  const token=normalizeCategoryToken(label.token);if(!token||!isAppCategoryName(label.category))continue;
  await db.prepare(`INSERT INTO app_category_labels(token,category,source,model_ver,created_at,updated_at) VALUES(?,?,?,?,?,?)
   ON CONFLICT(token) DO UPDATE SET category=excluded.category,source=excluded.source,model_ver=excluded.model_ver,updated_at=excluded.updated_at
   WHERE app_category_labels.source <> 'override' OR excluded.source='override'`)
   .bind(token,label.category,label.source,label.modelVer??null,now,now).run();
 }
}
export async function setCategoryOverride(db:D1Database,token:string,categoryName:AppCategoryName):Promise<void>{
 const clean=normalizeCategoryToken(token);if(!clean||!isAppCategoryName(categoryName))return;
 await upsertResolvedCategories(db,[{token:clean,category:categoryName,source:'override'}]);
}
export async function listAllCategories(db:D1Database):Promise<AppCategoryLabel[]>{
 const result=await db.prepare('SELECT token,category,source,model_ver,created_at,updated_at FROM app_category_labels ORDER BY updated_at DESC').all<{
 token:string;category:string;source:string;model_ver:string|null;created_at:string;updated_at:string;
 }>();
 return (result.results??[]).map(mapRow);
}
