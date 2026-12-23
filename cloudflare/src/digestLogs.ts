import type { D1Database } from './sentReports.js';
export interface DigestLogEntry{machineId:string;accountId:string|null;dateLocal:string;trackedSeconds:number;fired:boolean;failureReason:string|null;sentAtUtc:string;}
export interface WeeklyDigestLogEntry{machineId:string;accountId:string|null;weekEndLocal:string;trackedSeconds:number;fired:boolean;failureReason:string|null;sentAtUtc:string;}
export async function appendDigestLogEntryOnD1(db:D1Database,e:DigestLogEntry):Promise<void>{
 await db.prepare(`INSERT INTO digest_log(machine_id,account_id,date_local,tracked_seconds,fired,failure_reason,sent_at_utc)
 VALUES(?,?,?,?,?,?,?) ON CONFLICT(machine_id,date_local) DO UPDATE SET account_id=excluded.account_id,
 tracked_seconds=excluded.tracked_seconds,fired=excluded.fired,failure_reason=excluded.failure_reason,sent_at_utc=excluded.sent_at_utc`)
 .bind(e.machineId,e.accountId,e.dateLocal,e.trackedSeconds,e.fired?1:0,e.failureReason,e.sentAtUtc).run();
}
export async function wasDigestSentForAccountOnD1(db:D1Database,accountId:string,dateLocal:string):Promise<boolean>{
 const row=await db.prepare('SELECT 1 AS sent FROM digest_log WHERE account_id=? AND date_local=? AND fired=1 LIMIT 1')
 .bind(accountId,dateLocal).first<{sent:number}>();return row?.sent===1;
}
export async function listDigestLogEntriesOnD1(db:D1Database,limit=100):Promise<DigestLogEntry[]>{
 const n=Math.max(1,Math.min(Math.trunc(limit)||100,500));
 const r=await db.prepare('SELECT machine_id,account_id,date_local,tracked_seconds,fired,failure_reason,sent_at_utc FROM digest_log ORDER BY sent_at_utc DESC LIMIT ?')
 .bind(n).all<{machine_id:string;account_id:string|null;date_local:string;tracked_seconds:number;fired:number;failure_reason:string|null;sent_at_utc:string}>();
 return (r.results??[]).map(x=>({machineId:x.machine_id,accountId:x.account_id,dateLocal:x.date_local,
 trackedSeconds:x.tracked_seconds,fired:x.fired===1,failureReason:x.failure_reason,sentAtUtc:x.sent_at_utc}));
}
export async function appendWeeklyDigestLogEntryOnD1(db:D1Database,e:WeeklyDigestLogEntry):Promise<void>{
 await db.prepare(`INSERT INTO weekly_digest_log(machine_id,account_id,week_end_local,tracked_seconds,fired,failure_reason,sent_at_utc)
 VALUES(?,?,?,?,?,?,?) ON CONFLICT(machine_id,week_end_local) DO UPDATE SET account_id=excluded.account_id,
 tracked_seconds=excluded.tracked_seconds,fired=excluded.fired,failure_reason=excluded.failure_reason,sent_at_utc=excluded.sent_at_utc`)
 .bind(e.machineId,e.accountId,e.weekEndLocal,e.trackedSeconds,e.fired?1:0,e.failureReason,e.sentAtUtc).run();
}
export async function wasWeeklyDigestSentForAccountOnD1(db:D1Database,accountId:string,weekEndLocal:string):Promise<boolean>{
 const row=await db.prepare('SELECT 1 AS sent FROM weekly_digest_log WHERE account_id=? AND week_end_local=? AND fired=1 LIMIT 1')
 .bind(accountId,weekEndLocal).first<{sent:number}>();return row?.sent===1;
}
export async function listWeeklyDigestLogEntriesOnD1(db:D1Database,limit=100):Promise<WeeklyDigestLogEntry[]>{
 const n=Math.max(1,Math.min(Math.trunc(limit)||100,500));
 const r=await db.prepare('SELECT machine_id,account_id,week_end_local,tracked_seconds,fired,failure_reason,sent_at_utc FROM weekly_digest_log ORDER BY sent_at_utc DESC LIMIT ?')
 .bind(n).all<{machine_id:string;account_id:string|null;week_end_local:string;tracked_seconds:number;fired:number;failure_reason:string|null;sent_at_utc:string}>();
 return (r.results??[]).map(x=>({machineId:x.machine_id,accountId:x.account_id,weekEndLocal:x.week_end_local,
 trackedSeconds:x.tracked_seconds,fired:x.fired===1,failureReason:x.failure_reason,sentAtUtc:x.sent_at_utc}));
}

/** Atomically reserves one weekly send per account/week. A stale pending claim may be reclaimed after 15 minutes. */
export async function claimWeeklyDigestSendOnD1(db:D1Database,accountId:string,weekEndLocal:string,machineId:string,now=new Date()):Promise<boolean>{
 const stamp=now.toISOString(),stale=new Date(now.getTime()-15*60*1000).toISOString();
 const result=await db.prepare(`INSERT INTO weekly_digest_claims(account_id,week_end_local,machine_id,status,claimed_at_utc)
 VALUES(?,?,?,'pending',?) ON CONFLICT(account_id,week_end_local) DO UPDATE SET
 machine_id=excluded.machine_id,status='pending',claimed_at_utc=excluded.claimed_at_utc,
 sent_at_utc=NULL,failure_reason=NULL
 WHERE weekly_digest_claims.status='failed' OR
 (weekly_digest_claims.status='pending' AND weekly_digest_claims.claimed_at_utc<?)`)
 .bind(accountId,weekEndLocal,machineId,stamp,stale).run();
 return (result.meta?.changes??0)>0;
}
export async function finishWeeklyDigestSendOnD1(db:D1Database,accountId:string,weekEndLocal:string,sent:boolean,failureReason:string|null,now=new Date()):Promise<void>{
 const stamp=now.toISOString();
 await db.prepare(`UPDATE weekly_digest_claims SET status=?,sent_at_utc=?,failure_reason=?
 WHERE account_id=? AND week_end_local=?`).bind(sent?'sent':'failed',sent?stamp:null,failureReason,accountId,weekEndLocal).run();
}

/** Atomically reserves one daily send per account/date; stale pending claims can be recovered after 15 minutes. */
export async function claimDailyDigestSendOnD1(db:D1Database,accountId:string,dateLocal:string,machineId:string,now=new Date()):Promise<boolean>{
 const stamp=now.toISOString(),stale=new Date(now.getTime()-15*60*1000).toISOString();
 const result=await db.prepare(`INSERT INTO daily_digest_claims(account_id,date_local,machine_id,status,claimed_at_utc)
 VALUES(?,?,?,'pending',?) ON CONFLICT(account_id,date_local) DO UPDATE SET
 machine_id=excluded.machine_id,status='pending',claimed_at_utc=excluded.claimed_at_utc,
 sent_at_utc=NULL,failure_reason=NULL
 WHERE daily_digest_claims.status='failed' OR
 (daily_digest_claims.status='pending' AND daily_digest_claims.claimed_at_utc<?)`)
 .bind(accountId,dateLocal,machineId,stamp,stale).run();
 return (result.meta?.changes??0)>0;
}
export async function finishDailyDigestSendOnD1(db:D1Database,accountId:string,dateLocal:string,sent:boolean,failureReason:string|null,now=new Date()):Promise<void>{
 const stamp=now.toISOString();
 await db.prepare(`UPDATE daily_digest_claims SET status=?,sent_at_utc=?,failure_reason=?
 WHERE account_id=? AND date_local=?`).bind(sent?'sent':'failed',sent?stamp:null,failureReason,accountId,dateLocal).run();
}
