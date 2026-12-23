/**
 * Cloudflare D1 implementation of the sent-report store.
 *
 * This module is deliberately isolated from the Express/Node application. It preserves the
 * production store's key guarantees: claim-before-send, report-id idempotency, and public access
 * to frozen HTML only after a successful send.
 */

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  run<T = unknown>(): Promise<{ success: boolean; meta?: { changes?: number }; results?: T[] }>;
  first<T = unknown>(column?: string): Promise<T | null>;
  all<T = unknown>(): Promise<{ success: boolean; results: T[] }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch?<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<{ success: boolean; meta?: { changes?: number }; results?: T[] }>>;
}

export interface SentReportRecord {
  reportId: string;
  accountId: string;
  deviceId: string;
  machineId: string;
  projectName: string;
  rangeStartLocal: string;
  rangeEndLocal: string;
  recipientEmail: string;
  recipientName: string;
  fromName: string;
  replyTo: string;
  totalHours: number;
  daysWorked: number;
  tasksCompleted: number;
  tasksTotal: number;
  linesJson: string;
  dailyJson: string;
  requestedAtUtc: string;
  sentAtUtc: string;
  sendState: string;
  sendError: string;
  pageToken: string;
  pageHtml: string;
  summary: string;
}

type SentReportRow = {
  report_id: string;
  account_id: string;
  device_id: string;
  machine_id: string;
  project_name: string;
  range_start_local: string;
  range_end_local: string;
  recipient_email: string;
  recipient_name: string;
  from_name: string;
  reply_to: string;
  total_hours: number;
  days_worked: number;
  tasks_completed: number;
  tasks_total: number;
  lines_json: string;
  daily_json: string;
  requested_at_utc: string;
  sent_at_utc: string | null;
  send_state: string;
  send_error: string;
  page_token: string | null;
  page_html: string;
  summary: string;
};

function toRecord(row: SentReportRow): SentReportRecord {
  return {
    reportId: row.report_id,
    accountId: row.account_id,
    deviceId: row.device_id,
    machineId: row.machine_id,
    projectName: row.project_name,
    rangeStartLocal: row.range_start_local,
    rangeEndLocal: row.range_end_local,
    recipientEmail: row.recipient_email,
    recipientName: row.recipient_name,
    fromName: row.from_name,
    replyTo: row.reply_to,
    totalHours: Number(row.total_hours ?? 0),
    daysWorked: Number(row.days_worked ?? 0),
    tasksCompleted: Number(row.tasks_completed ?? 0),
    tasksTotal: Number(row.tasks_total ?? 0),
    linesJson: typeof row.lines_json === 'string' ? row.lines_json : JSON.stringify(row.lines_json ?? []),
    dailyJson: typeof row.daily_json === 'string' ? row.daily_json : JSON.stringify(row.daily_json ?? []),
    requestedAtUtc: row.requested_at_utc ? new Date(row.requested_at_utc).toISOString() : '',
    sentAtUtc: row.sent_at_utc ? new Date(row.sent_at_utc).toISOString() : '',
    sendState: row.send_state ?? 'pending',
    sendError: row.send_error ?? '',
    pageToken: row.page_token ?? '',
    pageHtml: row.page_html ?? '',
    summary: row.summary ?? ''
  };
}

/** Reserve a report ID before contacting the email provider. A duplicate must never send twice. */
export async function claimReportForSend(db: D1Database, record: SentReportRecord): Promise<boolean> {
  const result = await db.prepare(`
    INSERT OR IGNORE INTO sent_reports (
      report_id, account_id, device_id, machine_id, project_name,
      range_start_local, range_end_local, recipient_email, recipient_name,
      from_name, reply_to, total_hours, days_worked, tasks_completed, tasks_total,
      lines_json, daily_json, requested_at_utc, sent_at_utc, send_state, send_error,
      page_token, page_html, summary
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', '', ?, ?, ?)
  `).bind(
    record.reportId, record.accountId, record.deviceId, record.machineId, record.projectName,
    record.rangeStartLocal, record.rangeEndLocal, record.recipientEmail, record.recipientName,
    record.fromName, record.replyTo, record.totalHours, record.daysWorked,
    record.tasksCompleted, record.tasksTotal, record.linesJson, record.dailyJson,
    record.requestedAtUtc, record.pageToken, record.pageHtml, record.summary
  ).run();

  return (result.meta?.changes ?? 0) === 1;
}

export async function markReportOutcome(
  db: D1Database,
  reportId: string,
  sent: boolean,
  sentAtUtc: string,
  error: string
): Promise<void> {
  await db.prepare(`
    UPDATE sent_reports
    SET send_state = ?, sent_at_utc = ?, send_error = ?
    WHERE report_id = ?
  `).bind(sent ? 'sent' : 'failed', sent ? sentAtUtc : null, error, reportId).run();
}

/** Return only the frozen HTML, and only after delivery succeeded. */
export async function getReportPageByToken(db: D1Database, token: string): Promise<string | null> {
  if (!token || token.length < 20) return null;

  return await db.prepare(`
    SELECT page_html FROM sent_reports
    WHERE page_token = ? AND send_state = 'sent' AND page_html <> ''
    LIMIT 1
  `).bind(token).first<string>('page_html');
}

export async function getSentReport(db: D1Database, reportId: string): Promise<SentReportRecord | null> {
  const row = await db.prepare('SELECT * FROM sent_reports WHERE report_id = ? LIMIT 1')
    .bind(reportId).first<SentReportRow>();
  return row ? toRecord(row) : null;
}

/** A real delete, scoped to the owning account; a missing row is already successfully deleted. */
export async function deleteSentReport(
  db: D1Database,
  reportId: string,
  accountId: string
): Promise<boolean> {
  const owner = await db.prepare('SELECT account_id FROM sent_reports WHERE report_id = ? LIMIT 1')
    .bind(reportId).first<{ account_id: string }>();

  if (owner && owner.account_id !== accountId) return false;

  await db.prepare('DELETE FROM sent_reports WHERE report_id = ? AND account_id = ?')
    .bind(reportId, accountId).run();
  return true;
}
