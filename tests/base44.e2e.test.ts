import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { LisBridgeApp } from '../src/bridge.ts';
import { loadTestMappings } from '../src/config.ts';
import type { AppConfig } from '../src/types.ts';
import { runDiasysR910IdeeQuery } from '../simulators/sim-diasys-r910.ts';
import { sendAstmSession } from '../simulators/sim-sysmex-xn330.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Base44 LIS Labkes PWK Integration End-to-End', () => {
  const specimens = [
    {
      id: 'spec-1',
      order_id: 'ord-1',
      no_lab: 'LAB-2026-0001',
      barcode: '0042250371',
      jenis_spesimen: 'Serum',
      status: 'diterima',
    },
  ];
  const orders = [
    {
      id: 'ord-1',
      no_lab: 'LAB-2026-0001',
      patient_id: 'pat-1168',
      nama_pasien: 'DEWI SARI',
      tgl_lahir: '1990-03-11',
      jenis_kelamin: 'P',
      prioritas: 'cito',
      status: 'diterima',
    },
  ];
  const orderItems = [
    {
      id: 'oi-gdp',
      order_id: 'ord-1',
      no_lab: 'LAB-2026-0001',
      test_kode: 'GDP',
      test_nama: 'Glukosa Puasa',
      bagian: 'Kimia Klinik',
      jenis_spesimen: 'Serum',
      status: 'menunggu',
    },
    {
      id: 'oi-krea',
      order_id: 'ord-1',
      no_lab: 'LAB-2026-0001',
      test_kode: 'KREA',
      test_nama: 'Kreatinin',
      bagian: 'Kimia Klinik',
      jenis_spesimen: 'Serum',
      status: 'menunggu',
    },
  ];
  const results: Array<Record<string, unknown>> = [
    // Pre-existing validated result for KREA -> must NEVER be overwritten by bridge!
    {
      id: 'res-validated-krea',
      order_item_id: 'oi-krea',
      order_id: 'ord-1',
      no_lab: 'LAB-2026-0001',
      test_kode: 'KREA',
      nilai_angka: 0.85,
      status: 'divalidasi',
    },
  ];

  let mockBase44: http.Server;
  let mockPort = 0;
  let app: LisBridgeApp;
  const r910Port = 17669;

  before(async () => {
    mockBase44 = http.createServer(async (req, res) => {
      assert.equal(req.headers.authorization, 'Bearer pat-secret-token');
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const parts = url.pathname.split('/').filter(Boolean); // ['api', 'entities', Entity, id?]
      const entity = parts[2];
      const entityId = parts[3];
      const qParam = url.searchParams.get('q');
      const filter = qParam ? (JSON.parse(qParam) as Record<string, string>) : {};

      const readBody = async (): Promise<Record<string, unknown>> => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const raw = Buffer.concat(chunks).toString('utf8');
        return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      };

      const send = (code: number, data: unknown): void => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };

      if (req.method === 'GET' && entity === 'Specimen') {
        return send(200, specimens.filter((s) => !filter.barcode || s.barcode === filter.barcode));
      }
      if (req.method === 'GET' && entity === 'Order') {
        if (entityId) {
          const found = orders.find((o) => o.id === entityId);
          return found ? send(200, found) : send(404, { error: 'Not found' });
        }
        return send(200, orders.filter((o) => !filter.no_lab || o.no_lab === filter.no_lab));
      }
      if (req.method === 'PUT' && entity === 'Order' && entityId) {
        const body = await readBody();
        const found = orders.find((o) => o.id === entityId);
        if (found) Object.assign(found, body);
        return send(200, found ?? {});
      }
      if (req.method === 'GET' && entity === 'OrderItem') {
        return send(200, orderItems.filter((oi) => !filter.order_id || oi.order_id === filter.order_id));
      }
      if (req.method === 'PUT' && entity === 'OrderItem' && entityId) {
        const body = await readBody();
        const found = orderItems.find((oi) => oi.id === entityId);
        if (found) Object.assign(found, body);
        return send(200, found ?? {});
      }
      if (req.method === 'GET' && entity === 'Result') {
        return send(200, results.filter((r) => !filter.order_id || r.order_id === filter.order_id));
      }
      if (req.method === 'POST' && entity === 'Result') {
        const body = await readBody();
        const created = { id: `res-${results.length + 1}`, ...body };
        results.push(created);
        return send(201, created);
      }
      if (req.method === 'PUT' && entity === 'Result' && entityId) {
        const body = await readBody();
        const found = results.find((r) => r.id === entityId);
        if (found) Object.assign(found, body);
        return send(200, found ?? {});
      }

      send(404, { error: `Unhandled ${req.method} ${url.pathname}` });
    });

    await new Promise<void>((resolve) => {
      mockBase44.listen(0, '127.0.0.1', () => {
        const addr = mockBase44.address();
        mockPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    const mappings = loadTestMappings(process.cwd());
    const config: AppConfig = {
      lis: {
        mode: 'base44',
        base44ApiBaseUrl: `http://127.0.0.1:${mockPort}/api/entities`,
        bridgeOperatorEmail: 'bridge@labkes-pwk.local',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        apiKey: 'pat-secret-token',
        timeoutMs: 3000,
        retryIntervalMs: 1000,
        maxRetries: 3,
        forwardQcResults: false,
      },
      web: { host: '127.0.0.1', port: 0 },
      instruments: [
        {
          id: 'diasys-r910-1',
          name: 'DiaSys respons 910 (Kimia Klinik)',
          driver: 'diasys-r910',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: r910Port,
          options: {
            lisIdentifier: 'LIS-PATKLIN',
            instrumentIdentifier: 'DiasysTech^R910^280001',
          },
        },
      ],
    };

    app = new LisBridgeApp(config, mappings, ':memory:');
    await app.start();
  });

  after(async () => {
    await app.stop();
    await new Promise<void>((resolve) => mockBase44.close(() => resolve()));
  });

  it('handles Base44 Specimen/Order IDEE Query, creates Result with enum flag, updates statuses, and protects validated results', async () => {
    // 1. DiaSys respons 910 queries barcode 0042250371 -> bridge queries Base44 Specimen/Order/OrderItem
    const reply = await runDiasysR910IdeeQuery('127.0.0.1', r910Port, '0042250371');
    assert.equal(reply.length, 4);
    assert.match(reply[1], /^P\|1\|\|pat-1168\|\|SARI\^DEWI\|\|19900311\|F/);
    assert.match(reply[2], /^O\|1\|0042250371\|\|\^\^\^GLU\\\^\^\^CRE\|S/); // cito -> S

    // 2. DiaSys respons 910 sends results for GLU (new) and CRE (already divalidasi!)
    await sendAstmSession('127.0.0.1', r910Port, [
      'H|\\^&|||DiasysTech^R910^280001|||||LIS-PATKLIN||P|E1394-97|20261201092500',
      'P|1||pat-1168||SARI^DEWI||19900311|F',
      'O|1|0042250371||^^^GLU\\^^^CRE|S||||||||||S||||||||||F',
      'R|1|^^^GLU|215.4|mg/dL||>||F||5||202612010924',
      'R|2|^^^CRE|1.50|mg/dL||>||F||5||202612010924',
      'L|1|N',
    ]);

    await waitFor(() => results.some((r) => r.test_kode === 'GDP'));

    const gdpResult = results.find((r) => r.test_kode === 'GDP');
    assert.ok(gdpResult);
    assert.equal(gdpResult.order_item_id, 'oi-gdp');
    assert.equal(gdpResult.order_id, 'ord-1');
    assert.equal(gdpResult.no_lab, 'LAB-2026-0001');
    assert.equal(gdpResult.nilai_angka, 215.4);
    assert.equal(gdpResult.nilai_teks, '215.4');
    assert.equal(gdpResult.flag, 'H'); // '>' mapped to Base44 enum 'H'
    assert.equal(gdpResult.status, 'diperiksa');

    // Validated KREA result MUST remain untouched (0.85, divalidasi)
    const kreaResult = results.find((r) => r.test_kode === 'KREA');
    assert.ok(kreaResult);
    assert.equal(kreaResult.nilai_angka, 0.85);
    assert.equal(kreaResult.status, 'divalidasi');

    // OrderItem & Order statuses advanced to 'diperiksa'
    assert.equal(orderItems.find((oi) => oi.id === 'oi-gdp')?.status, 'diperiksa');
    assert.equal(orders[0].status, 'diperiksa');
  });
});
