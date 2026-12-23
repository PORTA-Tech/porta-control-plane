import type { D1Database } from './sentReports.js';
type DailyRow={date_local:string;day_of_week:number;tracked_seconds:number;focus_seconds:number;focus_pct:number;focus_score:number;longest_streak_seconds:number;pressure_avg_pct:number;distraction_count:number;avg_distraction_duration_seconds:number;context_switch_count:number;breaks_taken:number;breaks_suggested:number;most_distracted_hour:number|null;first_focus_utc:string|null};
export interface UserHistory {
 accountId:string;daysOfData:number;consecutiveStreak:number;focusTrend:'improving'|'stable'|'declining';
 avgFocusPct:number;avgFocusScore:number;avgTrackedMin:number;avgStreakMin:number;avgPressurePct:number;
 avgDistractionCount:number;avgDistractionDurMin:number;avgContextSwitches:number;avgBreaksTaken:number;avgBreaksSuggested:number;
 bestFocusPct:number;bestFocusScore:number;bestStreakMin:number;bestTrackedMin:number;
 bestStreakDate:string|null;bestFocusScoreDate:string|null;
 dowAvgFocusPct:Record<string,number>;dowAvgTrackedMin:Record<string,number>;dowAvgFocusScore:Record<string,number>;
 weakHour:number|null;strongWindowStart:number|null;strongWindowEnd:number|null;avgFocusEpisodeDurMin:number;updatedAtUtc:string;
}
const avg=(a:number[])=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const round=(n:number)=>Math.round(n*100)/100;
const day=(d:Date)=>d.toISOString().slice(0,10);
const addDays=(s:string,n:number)=>{const d=new Date(s+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+n);return day(d);};
function computeStreak(rows:DailyRow[],today:string):number{
 const dates=new Set(rows.filter(r=>r.tracked_seconds>=3600).map(r=>r.date_local));
 let count=0,expected=today;
 while(dates.has(expected)){count++;expected=addDays(expected,-1);}
 return count;
}
export async function recomputeUserHistoryOnD1(db:D1Database,accountId:string):Promise<UserHistory>{
 const result=await db.prepare('SELECT * FROM daily_stats WHERE account_id = ? ORDER BY date_local DESC').bind(accountId).all<DailyRow>();
 const rows=result.results??[], now=new Date(),today=day(now),d30=addDays(today,-30),d7=addDays(today,-7),d14=addDays(today,-14);
 const h:UserHistory={
  accountId,daysOfData:rows.length,consecutiveStreak:computeStreak(rows,today),focusTrend:'stable',
  avgFocusPct:0,avgFocusScore:0,avgTrackedMin:0,avgStreakMin:0,avgPressurePct:0,
  avgDistractionCount:0,avgDistractionDurMin:0,avgContextSwitches:0,avgBreaksTaken:0,avgBreaksSuggested:0,
  bestFocusPct:0,bestFocusScore:0,bestStreakMin:0,bestTrackedMin:0,bestStreakDate:null,bestFocusScoreDate:null,
  dowAvgFocusPct:{},dowAvgTrackedMin:{},dowAvgFocusScore:{},weakHour:null,strongWindowStart:null,strongWindowEnd:null,
  avgFocusEpisodeDurMin:0,updatedAtUtc:now.toISOString()
 };
 if(rows.length){
  const last7=rows.filter(r=>r.date_local>=d7),prior7=rows.filter(r=>r.date_local<d7&&r.date_local>=d14);
  if(rows.length>=7&&last7.length&&prior7.length){const diff=avg(last7.map(r=>r.focus_pct))-avg(prior7.map(r=>r.focus_pct));h.focusTrend=diff>=5?'improving':diff<=-5?'declining':'stable';}
  const rolling=rows.filter(r=>r.date_local>=d30);
  h.avgFocusPct=round(avg(rolling.map(r=>r.focus_pct)));
  h.avgFocusScore=round(avg(rolling.map(r=>r.focus_score)));
  h.avgTrackedMin=round(avg(rolling.map(r=>r.tracked_seconds/60)));
  h.avgStreakMin=round(avg(rolling.map(r=>r.longest_streak_seconds/60)));
  h.avgPressurePct=round(avg(rolling.map(r=>r.pressure_avg_pct)));
  h.avgDistractionCount=round(avg(rolling.map(r=>r.distraction_count)));
  h.avgDistractionDurMin=round(avg(rolling.map(r=>r.avg_distraction_duration_seconds/60)));
  h.avgContextSwitches=round(avg(rolling.map(r=>r.context_switch_count)));
  h.avgBreaksTaken=round(avg(rolling.map(r=>r.breaks_taken)));
  h.avgBreaksSuggested=round(avg(rolling.map(r=>r.breaks_suggested)));
  h.avgFocusEpisodeDurMin=round(avg(rolling.map(r=>r.focus_seconds/Math.max(1,r.distraction_count+1)/60)));
  const bestPct=rows.reduce((a,b)=>a.focus_pct>b.focus_pct?a:b),bestScore=rows.reduce((a,b)=>a.focus_score>b.focus_score?a:b);
  const bestStreak=rows.reduce((a,b)=>a.longest_streak_seconds>b.longest_streak_seconds?a:b);
  h.bestFocusPct=round(bestPct.focus_pct);h.bestFocusScore=round(bestScore.focus_score);
  h.bestStreakMin=round(bestStreak.longest_streak_seconds/60);
  h.bestTrackedMin=round(Math.max(...rows.map(r=>r.tracked_seconds))/60);
  h.bestStreakDate=bestStreak.date_local;h.bestFocusScoreDate=bestScore.date_local;
  const dow=new Map<number,DailyRow[]>();for(const r of rows){const a=dow.get(r.day_of_week)??[];a.push(r);dow.set(r.day_of_week,a);}
  for(const [k,a] of dow){if(a.length<2)continue;const key=String(k);h.dowAvgFocusPct[key]=round(avg(a.map(r=>r.focus_pct)));h.dowAvgTrackedMin[key]=round(avg(a.map(r=>r.tracked_seconds/60)));h.dowAvgFocusScore[key]=round(avg(a.map(r=>r.focus_score)));}
  if(rows.length>=14){
   const hours=new Map<number,number>();for(const r of rows){if(r.most_distracted_hour!==null)hours.set(r.most_distracted_hour,(hours.get(r.most_distracted_hour)??0)+1);}
   if(hours.size)h.weakHour=[...hours].sort((a,b)=>b[1]-a[1]||a[0]-b[0])[0]![0];
   const scores=new Map<number,number[]>();for(const r of rows){if(!r.first_focus_utc)continue;const hour=new Date(r.first_focus_utc).getUTCHours();const a=scores.get(hour)??[];a.push(r.focus_score);scores.set(hour,a);}
   if(scores.size){const best=[...scores].sort((a,b)=>avg(b[1])-avg(a[1]))[0]!;h.strongWindowStart=best[0];h.strongWindowEnd=best[0]+2;}
  }
 }
 await db.prepare(`INSERT INTO user_history(account_id,days_of_data,consecutive_streak,focus_trend,
 avg_focus_pct,avg_focus_score,avg_tracked_min,avg_streak_min,avg_pressure_pct,avg_distraction_count,
 avg_distraction_dur_min,avg_context_switches,avg_breaks_taken,avg_breaks_suggested,best_focus_pct,
 best_focus_score,best_streak_min,best_tracked_min,best_streak_date,best_focus_score_date,
 dow_avg_focus_pct,dow_avg_tracked_min,dow_avg_focus_score,weak_hour,strong_window_start,strong_window_end,
 avg_focus_episode_dur_min,updated_at_utc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(account_id) DO UPDATE SET days_of_data=excluded.days_of_data,consecutive_streak=excluded.consecutive_streak,
 focus_trend=excluded.focus_trend,avg_focus_pct=excluded.avg_focus_pct,avg_focus_score=excluded.avg_focus_score,
 avg_tracked_min=excluded.avg_tracked_min,avg_streak_min=excluded.avg_streak_min,avg_pressure_pct=excluded.avg_pressure_pct,
 avg_distraction_count=excluded.avg_distraction_count,avg_distraction_dur_min=excluded.avg_distraction_dur_min,
 avg_context_switches=excluded.avg_context_switches,avg_breaks_taken=excluded.avg_breaks_taken,
 avg_breaks_suggested=excluded.avg_breaks_suggested,best_focus_pct=excluded.best_focus_pct,
 best_focus_score=excluded.best_focus_score,best_streak_min=excluded.best_streak_min,best_tracked_min=excluded.best_tracked_min,
 best_streak_date=excluded.best_streak_date,best_focus_score_date=excluded.best_focus_score_date,
 dow_avg_focus_pct=excluded.dow_avg_focus_pct,dow_avg_tracked_min=excluded.dow_avg_tracked_min,
 dow_avg_focus_score=excluded.dow_avg_focus_score,weak_hour=excluded.weak_hour,
 strong_window_start=excluded.strong_window_start,strong_window_end=excluded.strong_window_end,
 avg_focus_episode_dur_min=excluded.avg_focus_episode_dur_min,updated_at_utc=excluded.updated_at_utc`)
 .bind(h.accountId,h.daysOfData,h.consecutiveStreak,h.focusTrend,h.avgFocusPct,h.avgFocusScore,h.avgTrackedMin,h.avgStreakMin,
 h.avgPressurePct,h.avgDistractionCount,h.avgDistractionDurMin,h.avgContextSwitches,h.avgBreaksTaken,h.avgBreaksSuggested,
 h.bestFocusPct,h.bestFocusScore,h.bestStreakMin,h.bestTrackedMin,h.bestStreakDate,h.bestFocusScoreDate,
 JSON.stringify(h.dowAvgFocusPct),JSON.stringify(h.dowAvgTrackedMin),JSON.stringify(h.dowAvgFocusScore),
 h.weakHour,h.strongWindowStart,h.strongWindowEnd,h.avgFocusEpisodeDurMin,h.updatedAtUtc).run();
 return h;
}

export async function getUserContextOnD1(db:D1Database,accountId:string):Promise<{
 firstName:string|null;weakHour:number|null;avgStreakMin:number|null;
 strongWindowStart:number|null;strongWindowEnd:number|null;daysOfData:number;
}>{
 const [profile,history]=await Promise.all([
  db.prepare('SELECT payload_json FROM accounts WHERE account_id = ? LIMIT 1').bind(accountId).first<{payload_json:string}>(),
  db.prepare('SELECT weak_hour,avg_streak_min,strong_window_start,strong_window_end,days_of_data FROM user_history WHERE account_id = ? LIMIT 1').bind(accountId).first<{
   weak_hour:number|null;avg_streak_min:number;strong_window_start:number|null;strong_window_end:number|null;days_of_data:number;
  }>()
 ]);
 let firstName:string|null=null;
 if(profile?.payload_json){try{const p=JSON.parse(profile.payload_json) as Record<string,unknown>;firstName=typeof p.firstName==='string'?p.firstName:null;}catch{/* malformed legacy payload */}}
 return {firstName,weakHour:history?.weak_hour??null,
  avgStreakMin:history&&history.avg_streak_min>0?Math.round(history.avg_streak_min):null,
  strongWindowStart:history?.strong_window_start??null,strongWindowEnd:history?.strong_window_end??null,
  daysOfData:history?.days_of_data??0};
}

export async function getUserHistoryOnD1(db:D1Database,accountId:string):Promise<UserHistory|null>{
 const r=await db.prepare('SELECT * FROM user_history WHERE account_id=? LIMIT 1').bind(accountId).first<Record<string,unknown>>();
 if(!r)return null;
 const object=(v:unknown):Record<string,number>=>{if(typeof v==='string'){try{const p=JSON.parse(v) as unknown;return p&&typeof p==='object'?p as Record<string,number>:{};}catch{return {};}}return v&&typeof v==='object'?v as Record<string,number>:{};};
 const n=(k:string)=>typeof r[k]==='number'&&Number.isFinite(r[k])?r[k] as number:0;
 const nullable=(k:string)=>typeof r[k]==='number'&&Number.isFinite(r[k])?r[k] as number:null;
 return {accountId,daysOfData:n('days_of_data'),consecutiveStreak:n('consecutive_streak'),
  focusTrend:r.focus_trend==='improving'||r.focus_trend==='declining'?r.focus_trend:'stable',
  avgFocusPct:n('avg_focus_pct'),avgFocusScore:n('avg_focus_score'),avgTrackedMin:n('avg_tracked_min'),
  avgStreakMin:n('avg_streak_min'),avgPressurePct:n('avg_pressure_pct'),avgDistractionCount:n('avg_distraction_count'),
  avgDistractionDurMin:n('avg_distraction_dur_min'),avgContextSwitches:n('avg_context_switches'),
  avgBreaksTaken:n('avg_breaks_taken'),avgBreaksSuggested:n('avg_breaks_suggested'),
  bestFocusPct:n('best_focus_pct'),bestFocusScore:n('best_focus_score'),bestStreakMin:n('best_streak_min'),
  bestTrackedMin:n('best_tracked_min'),bestStreakDate:typeof r.best_streak_date==='string'?r.best_streak_date:null,
  bestFocusScoreDate:typeof r.best_focus_score_date==='string'?r.best_focus_score_date:null,
  dowAvgFocusPct:object(r.dow_avg_focus_pct),dowAvgTrackedMin:object(r.dow_avg_tracked_min),
  dowAvgFocusScore:object(r.dow_avg_focus_score),weakHour:nullable('weak_hour'),
  strongWindowStart:nullable('strong_window_start'),strongWindowEnd:nullable('strong_window_end'),
  avgFocusEpisodeDurMin:n('avg_focus_episode_dur_min'),updatedAtUtc:typeof r.updated_at_utc==='string'?r.updated_at_utc:new Date().toISOString()};
}
