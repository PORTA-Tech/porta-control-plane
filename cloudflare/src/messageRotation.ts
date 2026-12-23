import type { D1Database } from './sentReports.js';
const SEVEN_DAYS_MS=7*24*60*60*1000;
export async function wasMessageShownRecentlyOnD1(db:D1Database,accountId:string,messageKey:string,now=new Date()):Promise<boolean>{
 const cutoff=new Date(now.getTime()-SEVEN_DAYS_MS).toISOString();
 const row=await db.prepare('SELECT 1 AS shown FROM message_rotation WHERE account_id=? AND message_key=? AND shown_at_utc>? LIMIT 1')
  .bind(accountId,messageKey,cutoff).first<{shown:number}>();
 return row?.shown===1;
}
export async function recordMessageShownOnD1(db:D1Database,accountId:string,messageKey:string,now=new Date()):Promise<void>{
 const stamp=now.toISOString(),cutoff=new Date(now.getTime()-SEVEN_DAYS_MS).toISOString();
 await db.batch([
  db.prepare('DELETE FROM message_rotation WHERE shown_at_utc<?').bind(cutoff),
  db.prepare('INSERT INTO message_rotation(account_id,message_key,shown_at_utc) VALUES(?,?,?) ON CONFLICT(account_id,message_key) DO UPDATE SET shown_at_utc=excluded.shown_at_utc')
   .bind(accountId,messageKey,stamp)
 ]);
}
