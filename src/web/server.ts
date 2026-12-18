import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LisBridgeApp } from '../bridge.ts';
import { buildAutofillList } from '../lis/autofill.ts';
import { buildHematologyExcelBuffer, prepareHematologyDataset } from '../lis/hematology-export.ts';
import type { LisOrderInfo, NormalizedLabMessage } from '../types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML_PATH = path.join(__dirname, 'index.html');

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  if (origin === 'https://elabkesda-purwakarta.epuskesmas.id') return true;
  if (origin.startsWith('chrome-extension://') || origin.startsWith('edge-extension://')) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  return false;
}

function getCorsHeaders(req: http.IncomingMessage): Record<string, string> {
  const origin = req.headers.origin;
  if (!isAllowedCorsOrigin(origin)) return {};
  return {
    'access-control-allow-origin': origin!,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-private-network': 'true',
    vary: 'Origin',
  };
}

function sendJson(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  statusCode: number,
  data: unknown
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...getCorsHeaders(req),
  });
  res.end(body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export class WebDashboardServer {
  private app: LisBridgeApp;
  private server: http.Server | null = null;

  constructor(app: LisBridgeApp) {
    this.app = app;
  }

  async start(): Promise<void> {
    const html = fs.readFileSync(DASHBOARD_HTML_PATH, 'utf8');
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

        if (req.method === 'OPTIONS') {
          const cors = getCorsHeaders(req);
          res.writeHead(204, cors);
          res.end();
          return;
        }

        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(html);
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/status') {
          sendJson(req, res, 200, {
            now: new Date().toISOString(),
            lisEndpoint: this.app.forwarder.getActiveEndpointLabel(),
            stats: this.app.store.getSummaryStats(),
            instruments: this.app.getStatuses(),
          });
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/autofill/results') {
          const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 40) || 40));
          const q = url.searchParams.get('q') || undefined;
          const includeQc = url.searchParams.get('includeQc') === '1';
          const fetchLimit = Math.min(500, Math.max(limit * 4, 120));
          const stored = this.app.store.listResults(fetchLimit);
          const results = buildAutofillList(stored, { q, limit, includeQc });
          sendJson(req, res, 200, {
            now: new Date().toISOString(),
            count: results.length,
            results,
          });
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/export/hematology/summary') {
          const fromDate = url.searchParams.get('from') || undefined;
          const toDate = url.searchParams.get('to') || undefined;
          const stored = this.app.store.listHematologyResults(5000);
          const messages = stored.map((r) => JSON.parse(r.payload_json) as NormalizedLabMessage);
          const { summary } = prepareHematologyDataset(messages, { fromDate, toDate });
          sendJson(req, res, 200, summary);
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/export/hematology.xlsx') {
          const fromDate = url.searchParams.get('from') || undefined;
          const toDate = url.searchParams.get('to') || undefined;
          const stored = this.app.store.listHematologyResults(5000);
          const messages = stored.map((r) => JSON.parse(r.payload_json) as NormalizedLabMessage);
          const { buffer } = await buildHematologyExcelBuffer(messages, { fromDate, toDate });
          const suffix = fromDate && toDate ? `${fromDate}_${toDate}` : fromDate ?? new Date().toISOString().slice(0, 10);
          const filename = `Hasil_LIS_Hematologi_${suffix}.xlsx`;
          res.writeHead(200, {
            'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'content-disposition': `attachment; filename="${filename}"`,
            'content-length': buffer.length,
          });
          res.end(buffer);
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/results') {
          const page = Number(url.searchParams.get('page') ?? 1) || 1;
          const rawPageSize = url.searchParams.get('pageSize') ?? url.searchParams.get('limit') ?? '25';
          const pageSize = Math.max(1, Math.min(200, Number(rawPageSize) || 25));
          const instrumentId = url.searchParams.get('instrumentId') || undefined;
          const dateFrom = url.searchParams.get('dateFrom') || undefined;
          const dateTo = url.searchParams.get('dateTo') || undefined;
          const status = url.searchParams.get('status') || undefined;
          const q = url.searchParams.get('q') || undefined;
          const paged = this.app.store.listResultsPaginated({
            page,
            pageSize,
            dateFrom,
            dateTo,
            instrumentId,
            status,
            q,
          });
          const rows = paged.rows.map((r) => ({
            ...r,
            payload: JSON.parse(r.payload_json),
          }));
          sendJson(req, res, 200, {
            results: rows,
            total: paged.total,
            page: paged.page,
            pageSize: paged.pageSize,
            totalPages: paged.totalPages,
          });
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/raw-logs') {
          const limit = Math.min(200, Number(url.searchParams.get('limit') ?? 60));
          const instrumentId = url.searchParams.get('instrumentId') || undefined;
          sendJson(req, res, 200, { logs: this.app.store.listRawLogs(limit, instrumentId) });
          return;
        }

        if (req.method === 'POST' && url.pathname.startsWith('/api/outbox/') && url.pathname.endsWith('/retry')) {
          const parts = url.pathname.split('/');
          const outboxId = Number(parts[3]);
          if (Number.isNaN(outboxId)) {
            sendJson(req, res, 400, { error: 'Invalid outboxId' });
            return;
          }
          this.app.store.requeueOutboxItem(outboxId);
          void this.app.forwarder.flushOnce();
          sendJson(req, res, 200, { ok: true, outboxId });
          return;
        }

        if (req.method === 'POST' && url.pathname.startsWith('/api/outbox/') && url.pathname.endsWith('/reassign')) {
          const parts = url.pathname.split('/');
          const outboxId = Number(parts[3]);
          if (Number.isNaN(outboxId)) {
            sendJson(req, res, 400, { error: 'Invalid outboxId' });
            return;
          }
          const body = (await readJsonBody(req)) as { sampleId?: string };
          const newSampleId = String(body.sampleId ?? '').trim();
          if (!newSampleId) {
            sendJson(req, res, 400, { error: 'sampleId wajib diisi' });
            return;
          }
          const updated = this.app.store.updateOutboxSampleIdAndRequeue(outboxId, newSampleId);
          void this.app.forwarder.flushOnce();
          sendJson(req, res, 200, { ok: true, outboxId, ...updated });
          return;
        }

        if (req.method === 'GET' && url.pathname === '/api/orders') {
          sendJson(req, res, 200, { orders: this.app.store.listPendingOrders(50) });
          return;
        }

        if (req.method === 'POST' && url.pathname === '/api/orders') {
          const body = (await readJsonBody(req)) as Partial<LisOrderInfo>;
          if (!body.sampleId || !Array.isArray(body.tests) || body.tests.length === 0) {
            sendJson(req, res, 400, { error: 'sampleId dan tests[] wajib diisi' });
            return;
          }
          const order: LisOrderInfo = {
            sampleId: String(body.sampleId).trim(),
            patientId: body.patientId ? String(body.patientId).trim() : undefined,
            patientLastName: body.patientLastName ? String(body.patientLastName).trim() : undefined,
            patientFirstName: body.patientFirstName ? String(body.patientFirstName).trim() : undefined,
            patientDob: body.patientDob ? String(body.patientDob).trim() : undefined,
            patientGender: body.patientGender ?? 'U',
            sampleType: body.sampleType ?? 'S',
            priority: body.priority ?? 'R',
            tests: body.tests.map((t) => String(t).trim()).filter(Boolean),
          };
          this.app.store.upsertPendingOrder(order);
          sendJson(req, res, 201, { ok: true, order });
          return;
        }

        sendJson(req, res, 404, { error: 'Not Found' });
      } catch (err) {
        sendJson(req, res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.on('error', reject);
      server.listen(this.app.config.web.port, this.app.config.web.host, () => {
        this.server = server;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
