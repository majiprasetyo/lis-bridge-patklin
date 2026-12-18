import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { LisOrderInfo, NormalizedLabMessage } from '../types.ts';

export interface RawLogRecord {
  id: number;
  instrument_id: string;
  direction: 'IN' | 'OUT';
  protocol: string;
  raw_payload: string;
  hex_preview: string;
  created_at: string;
}

export interface StoredLabResult {
  id: number;
  instrument_id: string;
  driver: string;
  sample_id: string;
  patient_id: string | null;
  patient_name: string | null;
  is_qc: number;
  item_count: number;
  payload_json: string;
  raw_log_id: number | null;
  created_at: string;
}

export interface OutboxRecord {
  id: number;
  result_id: number;
  instrument_id: string;
  sample_id: string;
  status: 'PENDING' | 'SENT' | 'FAILED' | 'SKIPPED_QC';
  attempts: number;
  last_error: string | null;
  next_retry_at: string;
  sent_at: string | null;
  created_at: string;
}

export class BridgeStore {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;

      CREATE TABLE IF NOT EXISTS raw_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instrument_id TEXT NOT NULL,
        direction TEXT NOT NULL,
        protocol TEXT NOT NULL,
        raw_payload TEXT NOT NULL,
        hex_preview TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS lab_results (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        instrument_id TEXT NOT NULL,
        driver TEXT NOT NULL,
        sample_id TEXT NOT NULL,
        patient_id TEXT,
        patient_name TEXT,
        is_qc INTEGER NOT NULL DEFAULT 0,
        item_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL,
        raw_log_id INTEGER,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbox_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        result_id INTEGER NOT NULL,
        instrument_id TEXT NOT NULL,
        sample_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        next_retry_at TEXT NOT NULL,
        sent_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (result_id) REFERENCES lab_results(id)
      );

      CREATE TABLE IF NOT EXISTS pending_orders (
        sample_id TEXT PRIMARY KEY,
        order_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_raw_logs_created ON raw_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_lab_results_sample ON lab_results(sample_id);
      CREATE INDEX IF NOT EXISTS idx_lab_results_created ON lab_results(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_queue(status, next_retry_at);
    `);
  }

  logRaw(
    instrumentId: string,
    direction: 'IN' | 'OUT',
    protocol: string,
    rawPayload: string | Buffer
  ): number {
    const buf = typeof rawPayload === 'string' ? Buffer.from(rawPayload, 'utf8') : rawPayload;
    const text = buf.toString('utf8');
    const hexPreview = buf.subarray(0, 256).toString('hex').match(/.{1,2}/g)?.join(' ') ?? '';
    const now = new Date().toISOString();

    const stmt = this.db.prepare(`
      INSERT INTO raw_logs (instrument_id, direction, protocol, raw_payload, hex_preview, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const res = stmt.run(instrumentId, direction, protocol, text, hexPreview, now);
    return Number(res.lastInsertRowid);
  }

  saveLabResult(msg: NormalizedLabMessage, forwardQc: boolean): { resultId: number; outboxId: number } {
    const now = new Date().toISOString();
    const insertResult = this.db.prepare(`
      INSERT INTO lab_results (
        instrument_id, driver, sample_id, patient_id, patient_name,
        is_qc, item_count, payload_json, raw_log_id, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const res = insertResult.run(
      msg.instrumentId,
      msg.driver,
      msg.sampleId,
      msg.patientId ?? null,
      msg.patientName ?? null,
      msg.isQc ? 1 : 0,
      msg.items.length,
      JSON.stringify(msg),
      msg.rawLogId ?? null,
      now
    );
    const resultId = Number(res.lastInsertRowid);

    const status = msg.isQc && !forwardQc ? 'SKIPPED_QC' : 'PENDING';
    const insertOutbox = this.db.prepare(`
      INSERT INTO outbox_queue (result_id, instrument_id, sample_id, status, attempts, next_retry_at, created_at)
      VALUES (?, ?, ?, ?, 0, ?, ?)
    `);
    const outRes = insertOutbox.run(resultId, msg.instrumentId, msg.sampleId, status, now, now);
    return { resultId, outboxId: Number(outRes.lastInsertRowid) };
  }

  getDueOutboxItems(limit = 20): Array<OutboxRecord & { payload_json: string }> {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      SELECT o.*, r.payload_json
      FROM outbox_queue o
      JOIN lab_results r ON r.id = o.result_id
      WHERE o.status = 'PENDING' AND o.next_retry_at <= ?
      ORDER BY o.id ASC
      LIMIT ?
    `);
    return stmt.all(now, limit) as unknown as Array<OutboxRecord & { payload_json: string }>;
  }

  markOutboxSent(outboxId: number): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`UPDATE outbox_queue SET status = 'SENT', sent_at = ?, last_error = NULL WHERE id = ?`)
      .run(now, outboxId);
  }

  markOutboxRetry(outboxId: number, attempts: number, maxRetries: number, errorMessage: string, retryDelayMs: number): void {
    const nextStatus = attempts >= maxRetries ? 'FAILED' : 'PENDING';
    const nextRetry = new Date(Date.now() + retryDelayMs).toISOString();
    this.db
      .prepare(
        `UPDATE outbox_queue SET status = ?, attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?`
      )
      .run(nextStatus, attempts, errorMessage, nextRetry, outboxId);
  }

  requeueOutboxItem(outboxId: number): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE outbox_queue SET status = 'PENDING', attempts = 0, last_error = NULL, next_retry_at = ? WHERE id = ?`
      )
      .run(now, outboxId);
  }

  updateOutboxSampleIdAndRequeue(outboxId: number, newSampleId: string): { resultId: number; sampleId: string } {
    const trimmed = newSampleId.trim();
    if (!trimmed) {
      throw new Error('Sample ID baru tidak boleh kosong');
    }
    const row = this.db
      .prepare(
        `SELECT o.result_id, r.sample_id, r.payload_json
         FROM outbox_queue o
         JOIN lab_results r ON r.id = o.result_id
         WHERE o.id = ?`
      )
      .get(outboxId) as { result_id: number; sample_id: string; payload_json: string } | undefined;

    if (!row) {
      throw new Error(`Outbox item #${outboxId} tidak ditemukan`);
    }

    const payload = JSON.parse(row.payload_json) as NormalizedLabMessage;
    const originalId = payload.deviceMetadata?.originalSampleId ?? payload.sampleId;
    payload.deviceMetadata = {
      ...(payload.deviceMetadata ?? {}),
      originalSampleId: originalId,
      reassignedAt: new Date().toISOString(),
    };
    payload.sampleId = trimmed;
    const now = new Date().toISOString();

    this.db
      .prepare(`UPDATE lab_results SET sample_id = ?, payload_json = ? WHERE id = ?`)
      .run(trimmed, JSON.stringify(payload), row.result_id);

    this.db
      .prepare(
        `UPDATE outbox_queue
         SET sample_id = ?, status = 'PENDING', attempts = 0, last_error = NULL, next_retry_at = ?, sent_at = NULL
         WHERE id = ?`
      )
      .run(trimmed, now, outboxId);

    return { resultId: row.result_id, sampleId: trimmed };
  }

  upsertPendingOrder(order: LisOrderInfo): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pending_orders (sample_id, order_json, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(sample_id) DO UPDATE SET order_json = excluded.order_json, created_at = excluded.created_at`
      )
      .run(order.sampleId, JSON.stringify(order), now);
  }

  getPendingOrder(sampleId: string): LisOrderInfo | null {
    const row = this.db
      .prepare(`SELECT order_json FROM pending_orders WHERE sample_id = ?`)
      .get(sampleId) as { order_json: string } | undefined;
    if (!row) return null;
    return JSON.parse(row.order_json) as LisOrderInfo;
  }

  listPendingOrders(limit = 50): LisOrderInfo[] {
    const rows = this.db
      .prepare(`SELECT order_json FROM pending_orders ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Array<{ order_json: string }>;
    return rows.map((r) => JSON.parse(r.order_json) as LisOrderInfo);
  }

  listRawLogs(limit = 50, instrumentId?: string): RawLogRecord[] {
    if (instrumentId) {
      return this.db
        .prepare(`SELECT * FROM raw_logs WHERE instrument_id = ? ORDER BY id DESC LIMIT ?`)
        .all(instrumentId, limit) as unknown as RawLogRecord[];
    }
    return this.db
      .prepare(`SELECT * FROM raw_logs ORDER BY id DESC LIMIT ?`)
      .all(limit) as unknown as RawLogRecord[];
  }

  listResults(limit = 50, instrumentId?: string): Array<StoredLabResult & { outbox_status: string; outbox_id: number; attempts: number; last_error: string | null }> {
    if (instrumentId) {
      return this.db
        .prepare(`
          SELECT r.*, o.status AS outbox_status, o.id AS outbox_id, o.attempts, o.last_error
          FROM lab_results r
          LEFT JOIN outbox_queue o ON o.result_id = r.id
          WHERE r.instrument_id = ?
          ORDER BY r.id DESC
          LIMIT ?
        `)
        .all(instrumentId, limit) as unknown as Array<
        StoredLabResult & { outbox_status: string; outbox_id: number; attempts: number; last_error: string | null }
      >;
    }
    return this.db
      .prepare(`
        SELECT r.*, o.status AS outbox_status, o.id AS outbox_id, o.attempts, o.last_error
        FROM lab_results r
        LEFT JOIN outbox_queue o ON o.result_id = r.id
        ORDER BY r.id DESC
        LIMIT ?
      `)
      .all(limit) as unknown as Array<
      StoredLabResult & { outbox_status: string; outbox_id: number; attempts: number; last_error: string | null }
    >;
  }

  listResultsPaginated(options: {
    page?: number;
    pageSize?: number;
    dateFrom?: string;
    dateTo?: string;
    instrumentId?: string;
    status?: string;
    q?: string;
  } = {}): {
    rows: Array<StoredLabResult & { outbox_status: string; outbox_id: number; attempts: number; last_error: string | null }>;
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  } {
    const pageSize = Math.max(1, Math.min(200, Math.floor(options.pageSize ?? 25) || 25));
    const requestedPage = Math.max(1, Math.floor(options.page ?? 1) || 1);

    const where: string[] = [];
    const params: Array<string | number> = [];

    const parseYmd = (s: string): [number, number, number] | null => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
      return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };

    if (options.dateFrom) {
      const p = parseYmd(options.dateFrom);
      if (p) {
        where.push('r.created_at >= ?');
        params.push(new Date(p[0], p[1] - 1, p[2], 0, 0, 0, 0).toISOString());
      }
    }
    if (options.dateTo) {
      const p = parseYmd(options.dateTo);
      if (p) {
        where.push('r.created_at <= ?');
        params.push(new Date(p[0], p[1] - 1, p[2], 23, 59, 59, 999).toISOString());
      }
    }
    if (options.instrumentId) {
      where.push('r.instrument_id = ?');
      params.push(options.instrumentId);
    }
    if (options.status) {
      where.push('o.status = ?');
      params.push(options.status);
    }
    if (options.q && options.q.trim()) {
      const like = `%${options.q.trim()}%`;
      where.push('(r.sample_id LIKE ? OR COALESCE(r.patient_name, \'\') LIKE ? OR COALESCE(r.patient_id, \'\') LIKE ?)');
      params.push(like, like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const countRow = this.db
      .prepare(`
        SELECT COUNT(*) AS cnt
        FROM lab_results r
        LEFT JOIN outbox_queue o ON o.result_id = r.id
        ${whereSql}
      `)
      .get(...params) as { cnt: number };

    const total = Number(countRow?.cnt ?? 0);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    const rows = this.db
      .prepare(`
        SELECT r.*, o.status AS outbox_status, o.id AS outbox_id, o.attempts, o.last_error
        FROM lab_results r
        LEFT JOIN outbox_queue o ON o.result_id = r.id
        ${whereSql}
        ORDER BY r.id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...params, pageSize, offset) as unknown as Array<
      StoredLabResult & { outbox_status: string; outbox_id: number; attempts: number; last_error: string | null }
    >;

    return { rows, total, page, pageSize, totalPages };
  }

  listHematologyResults(limit = 5000): StoredLabResult[] {
    return this.db
      .prepare(`
        SELECT *
        FROM lab_results
        WHERE driver IN ('sysmex-xn330', 'mindray-bc20s-30s')
        ORDER BY id ASC
        LIMIT ?
      `)
      .all(limit) as unknown as StoredLabResult[];
  }

  getSummaryStats(): {
    totalResults: number;
    pendingOutbox: number;
    sentOutbox: number;
    failedOutbox: number;
    qcCount: number;
  } {
    const row = this.db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM lab_results) AS totalResults,
          (SELECT COUNT(*) FROM outbox_queue WHERE status = 'PENDING') AS pendingOutbox,
          (SELECT COUNT(*) FROM outbox_queue WHERE status = 'SENT') AS sentOutbox,
          (SELECT COUNT(*) FROM outbox_queue WHERE status = 'FAILED') AS failedOutbox,
          (SELECT COUNT(*) FROM lab_results WHERE is_qc = 1) AS qcCount
      `)
      .get() as Record<string, number>;

    return {
      totalResults: row.totalResults ?? 0,
      pendingOutbox: row.pendingOutbox ?? 0,
      sentOutbox: row.sentOutbox ?? 0,
      failedOutbox: row.failedOutbox ?? 0,
      qcCount: row.qcCount ?? 0,
    };
  }

  close(): void {
    this.db.close();
  }
}
