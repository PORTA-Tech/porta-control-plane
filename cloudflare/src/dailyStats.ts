import type { D1Database } from './sentReports.js';
export function normalizeGoalText(value:unknown):string|null {
  if(typeof value!=='string')return null; const v=value.trim(); return v?v.slice(0,200):null;
}
export function normalizeMiddayAnswer(value:unknown):string|null {
  if(typeof value!=='string')return null; const v=value.trim().toLowerCase();
  return v==='yes'||v==='partly'||v==='not_yet'?v:null;
}
function topApps(value:unknown):Array<{label:string;seconds:number;category:number}> {
  if(!Array.isArray(value))return [];
  return value.filter((x):x is Record<string,unknown>=>!!x&&typeof x==='object')
    .filter(x=>typeof x.label==='string'&&x.label.trim()&&typeof x.seconds==='number'&&Number.isFinite(x.seconds)&&x.seconds>0)
    .map(x=>({label:(x.label as string).trim().slice(0,40),seconds:x.seconds as number,
      category:typeof x.category==='number'&&Number.isFinite(x.category)?Math.trunc(x.category):0}));
}
function labelsByTarget(value:unknown):Array<{target:string;count:number;net:number}> {
  if(!Array.isArray(value))return [];
  return value.filter((x):x is Record<string,unknown>=>!!x&&typeof x==='object')
    .filter(x=>typeof x.target==='string'&&x.target.trim()&&typeof x.count==='number'&&Number.isFinite(x.count))
    .map(x=>({target:(x.target as string).trim().slice(0,40),count:Math.trunc(x.count as number),
      net:typeof x.net==='number'&&Number.isFinite(x.net)?Math.trunc(x.net):0}));
}
const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:0;
const optString=(v:unknown)=>typeof v==='string'&&v.trim()?v.trim():null;

export async function upsertDailyStatsOnD1(db:D1Database, accountId:string, body:Record<string,unknown>):Promise<boolean> {
  const dateLocal=typeof body.dateLocal==='string'?body.dateLocal.trim():'';
  if(!/^\d{4}-\d{2}-\d{2}$/.test(dateLocal))return false;
  const focusSeconds=num(body.focusSeconds), trackedSeconds=num(body.trackedSeconds);
  const parsed=new Date(dateLocal+'T00:00:00Z');
  if(!Number.isFinite(parsed.getTime()))return false;
  const dow=parsed.getUTCDay();
  const firstFocus=optString(body.firstFocusBlockUtc), peak=optString(body.peakPressureUtc);
  const apps=topApps(body.topApps), labels=labelsByTarget(body.labelsByTarget);
  await db.prepare(`INSERT INTO daily_stats (
    account_id,date_local,day_of_week,tracked_seconds,focus_seconds,focus_pct,focus_score,
    longest_streak_seconds,distraction_seconds,distraction_count,avg_distraction_duration_seconds,
    context_switch_count,overload_events,breaks_taken,breaks_suggested,social_media_loops,
    social_media_seconds,away_seconds,pressure_avg_pct,first_focus_utc,peak_pressure_utc,
    most_distracted_hour,top_apps,labels_today,labels_this_week,labels_by_target,
    prompts_shown_today,prompts_answered_today,prompts_shown_week,prompts_answered_week,goal,midday_answer
  ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(account_id,date_local) DO UPDATE SET
    day_of_week=excluded.day_of_week,tracked_seconds=excluded.tracked_seconds,focus_seconds=excluded.focus_seconds,
    focus_pct=excluded.focus_pct,focus_score=excluded.focus_score,longest_streak_seconds=excluded.longest_streak_seconds,
    distraction_seconds=excluded.distraction_seconds,distraction_count=excluded.distraction_count,
    avg_distraction_duration_seconds=excluded.avg_distraction_duration_seconds,context_switch_count=excluded.context_switch_count,
    overload_events=excluded.overload_events,breaks_taken=excluded.breaks_taken,breaks_suggested=excluded.breaks_suggested,
    social_media_loops=excluded.social_media_loops,social_media_seconds=excluded.social_media_seconds,
    away_seconds=excluded.away_seconds,pressure_avg_pct=excluded.pressure_avg_pct,
    first_focus_utc=excluded.first_focus_utc,peak_pressure_utc=excluded.peak_pressure_utc,
    most_distracted_hour=excluded.most_distracted_hour,top_apps=excluded.top_apps,
    labels_today=excluded.labels_today,labels_this_week=excluded.labels_this_week,labels_by_target=excluded.labels_by_target,
    prompts_shown_today=excluded.prompts_shown_today,prompts_answered_today=excluded.prompts_answered_today,
    prompts_shown_week=excluded.prompts_shown_week,prompts_answered_week=excluded.prompts_answered_week,
    goal=COALESCE(excluded.goal,daily_stats.goal),midday_answer=COALESCE(excluded.midday_answer,daily_stats.midday_answer)`)
  .bind(accountId,dateLocal,dow,trackedSeconds,focusSeconds,trackedSeconds>0?(focusSeconds/trackedSeconds)*100:0,
    num(body.focusQualityScore)*100,num(body.longestFocusStreakSeconds),num(body.distractionSeconds),
    num(body.fragmentationEpisodeCount),num(body.avgDistractionEpisodeDurationSeconds),num(body.contextSwitchCount),
    num(body.overloadEpisodeCount),num(body.breaksTakenCount),num(body.breaksSuggestedCount),num(body.socialMediaLoopCount),
    num(body.socialMediaSeconds),num(body.awaySeconds),0,firstFocus,peak,null,JSON.stringify(apps),
    Math.trunc(num(body.labelsToday)),Math.trunc(num(body.labelsThisWeek)),JSON.stringify(labels),
    Math.trunc(num(body.promptsShownToday)),Math.trunc(num(body.promptsAnsweredToday)),
    Math.trunc(num(body.promptsShownThisWeek)),Math.trunc(num(body.promptsAnsweredThisWeek)),
    normalizeGoalText(body.goal),normalizeMiddayAnswer(body.middayAnswer)).run();
  return true;
}

export interface DailyStatsOnD1 {
  accountId: string; dateLocal: string; dayOfWeek: number; trackedSeconds: number; focusSeconds: number;
  focusPct: number; focusScore: number; longestStreakSeconds: number; distractionSeconds: number;
  distractionCount: number; avgDistractionDurationSeconds: number; contextSwitchCount: number;
  overloadEvents: number; breaksTaken: number; breaksSuggested: number; socialMediaLoops: number;
  socialMediaSeconds: number; awaySeconds: number; pressureAvgPct: number; firstFocusUtc: string | null;
  peakPressureUtc: string | null; mostDistractedHour: number | null;
  topApps: Array<{label:string;seconds:number;category:number}>; goal: string | null; middayAnswer: string | null;
  labelsToday: number; labelsThisWeek: number; labelsByTarget: Array<{target:string;count:number;net:number}>;
  promptsShownToday: number; promptsAnsweredToday: number; promptsShownThisWeek: number; promptsAnsweredThisWeek: number;
}
export async function listDailyStatsForAccountOnD1(db: D1Database, accountId: string, limitDays = 90): Promise<DailyStatsOnD1[]> {
  const limit = Math.max(1, Math.min(Math.trunc(limitDays) || 90, 90));
  const result = await db.prepare(`SELECT * FROM daily_stats WHERE account_id = ? ORDER BY date_local DESC LIMIT ?`)
    .bind(accountId, limit).all<Record<string, unknown>>();
  return (result.results ?? []).map(row => ({
    accountId: String(row.account_id ?? accountId), dateLocal: String(row.date_local ?? ''),
    dayOfWeek: num(row.day_of_week), trackedSeconds: num(row.tracked_seconds), focusSeconds: num(row.focus_seconds),
    focusPct: num(row.focus_pct), focusScore: num(row.focus_score), longestStreakSeconds: num(row.longest_streak_seconds),
    distractionSeconds: num(row.distraction_seconds), distractionCount: num(row.distraction_count),
    avgDistractionDurationSeconds: num(row.avg_distraction_duration_seconds), contextSwitchCount: num(row.context_switch_count),
    overloadEvents: num(row.overload_events), breaksTaken: num(row.breaks_taken), breaksSuggested: num(row.breaks_suggested),
    socialMediaLoops: num(row.social_media_loops), socialMediaSeconds: num(row.social_media_seconds),
    awaySeconds: num(row.away_seconds), pressureAvgPct: num(row.pressure_avg_pct),
    firstFocusUtc: typeof row.first_focus_utc === 'string' ? row.first_focus_utc : null,
    peakPressureUtc: typeof row.peak_pressure_utc === 'string' ? row.peak_pressure_utc : null,
    mostDistractedHour: typeof row.most_distracted_hour === 'number' ? row.most_distracted_hour : null,
    topApps: topApps(typeof row.top_apps === 'string' ? (() => { try { return JSON.parse(row.top_apps as string); } catch { return []; } })() : row.top_apps),
    goal: typeof row.goal === 'string' ? row.goal : null,
    middayAnswer: typeof row.midday_answer === 'string' ? row.midday_answer : null,
    labelsToday: num(row.labels_today), labelsThisWeek: num(row.labels_this_week),
    labelsByTarget: labelsByTarget(typeof row.labels_by_target === 'string' ? (() => { try { return JSON.parse(row.labels_by_target as string); } catch { return []; } })() : row.labels_by_target),
    promptsShownToday: num(row.prompts_shown_today), promptsAnsweredToday: num(row.prompts_answered_today),
    promptsShownThisWeek: num(row.prompts_shown_week), promptsAnsweredThisWeek: num(row.prompts_answered_week)
  }));
}
