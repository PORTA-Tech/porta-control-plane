import { describe, expect, it, vi } from 'vitest';
import {
  claimReportForSend,
  deleteSentReport,
  getReportPageByToken,
  type D1Database,
  type D1PreparedStatement,
  type SentReportRecord
} from './sentReports.js';

function statement(overrides: Partial<D1PreparedStatement> = {}): D1PreparedStatement {
  const value: D1PreparedStatement = {
    bind: vi.fn(() => value),
    run: vi.fn(async () => ({ success: true, meta: { changes: 1 } })),
    first: vi.fn(async () => null) as D1PreparedStatement['first'],
    all: vi.fn(async () => ({ success: true, results: [] })),
    ...overrides
  };
  return value;
}

function database(stmt: D1PreparedStatement): D1Database {
  return { prepare: vi.fn(() => stmt) };
}

const report: SentReportRecord = {
  reportId: 'report-1',
  accountId: 'account-1',
  deviceId: 'device-1',
  machineId: 'machine-1',
  projectName: 'Website work',
  rangeStartLocal: '2026-12-22',
  rangeEndLocal: '2026-12-22',
  recipientEmail: 'client@example.com',
  recipientName: 'Client',
  fromName: 'Consultant',
  replyTo: 'consultant@example.com',
  totalHours: 4,
  daysWorked: 1,
  tasksCompleted: 2,
  tasksTotal: 2,
  linesJson: '[]',
  dailyJson: '[]',
  requestedAtUtc: '2026-12-22T18:00:00.000Z',
  sentAtUtc: '',
  sendState: 'pending',
  sendError: '',
  pageToken: 'a'.repeat(43),
  pageHtml: '<!doctype html><html></html>',
  summary: 'Completed the agreed work.'
};

describe('Cloudflare D1 sent-report store', () => {
  it('claims a report using INSERT OR IGNORE and reports whether the ID was new', async () => {
    const stmt = statement();
    const db = database(stmt);

    await expect(claimReportForSend(db, report)).resolves.toBe(true);
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining('INSERT OR IGNORE INTO sent_reports'));
    expect(stmt.bind).toHaveBeenCalledWith(
      report.reportId, report.accountId, report.deviceId, report.machineId, report.projectName,
      report.rangeStartLocal, report.rangeEndLocal, report.recipientEmail, report.recipientName,
      report.fromName, report.replyTo, report.totalHours, report.daysWorked,
      report.tasksCompleted, report.tasksTotal, report.linesJson, report.dailyJson,
      report.requestedAtUtc, report.pageToken, report.pageHtml, report.summary
    );
  });

  it('rejects a duplicate report ID when D1 reports no inserted row', async () => {
    const stmt = statement({ run: vi.fn(async () => ({ success: true, meta: { changes: 0 } })) });
    await expect(claimReportForSend(database(stmt), report)).resolves.toBe(false);
  });

  it('does not query D1 for a token shorter than the minimum length', async () => {
    const db = database(statement());
    await expect(getReportPageByToken(db, 'short-token')).resolves.toBeNull();
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it('limits public token lookup to sent reports with non-empty frozen HTML', async () => {
    const stmt = statement({ first: vi.fn(async () => '<html>frozen</html>' as never) });
    const db = database(stmt);

    await expect(getReportPageByToken(db, 't'.repeat(43))).resolves.toBe('<html>frozen</html>');
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("send_state = 'sent'"));
    expect(db.prepare).toHaveBeenCalledWith(expect.stringContaining("page_html <> ''"));
  });

  it('refuses to delete another account’s report', async () => {
    const stmt = statement({ first: vi.fn(async () => ({ account_id: 'different-account' } as never)) });
    const db = database(stmt);

    await expect(deleteSentReport(db, 'report-1', 'account-1')).resolves.toBe(false);
    expect(db.prepare).toHaveBeenCalledTimes(1);
  });

  it('treats a missing report as already deleted', async () => {
    const stmt = statement({ first: vi.fn(async () => null) });
    const db = database(stmt);

    await expect(deleteSentReport(db, 'missing-report', 'account-1')).resolves.toBe(true);
    expect(db.prepare).toHaveBeenCalledTimes(2);
    expect(db.prepare).toHaveBeenLastCalledWith(
      'DELETE FROM sent_reports WHERE report_id = ? AND account_id = ?'
    );
  });
});
