import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { LisBridgeApp } from '../src/bridge.ts';
import { loadTestMappings } from '../src/config.ts';
import type { AppConfig } from '../src/types.ts';
import { runDiasysR910IdeeQuery } from '../simulators/sim-diasys-r910.ts';
import {
  buildSampleMindrayBc20s30sOrm,
  buildSampleMindrayBc20s30sOru,
  sendMindrayBc20s30sMessage,
} from '../simulators/sim-mindray-bc20s-30s.ts';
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
    {
      id: 'spec-2',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      barcode: 'BC30-HEM-02',
      jenis_spesimen: 'Darah EDTA',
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
    {
      id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      patient_id: 'pat-3002',
      nama_pasien: 'BUDI SANTOSO',
      tgl_lahir: '1982-01-23',
      jenis_kelamin: 'L',
      prioritas: 'rutin',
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
    {
      id: 'oi-hb',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      test_kode: 'HB',
      test_nama: 'Hemoglobin',
      bagian: 'Hematologi',
      jenis_spesimen: 'Darah EDTA',
      status: 'menunggu',
    },
    {
      id: 'oi-leu',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      test_kode: 'LEU',
      test_nama: 'Leukosit',
      bagian: 'Hematologi',
      jenis_spesimen: 'Darah EDTA',
      status: 'menunggu',
    },
    {
      id: 'oi-lim',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      test_kode: 'DIFF-LIM',
      test_nama: 'Limfosit',
      bagian: 'Hematologi',
      jenis_spesimen: 'Darah EDTA',
      status: 'menunggu',
    },
    {
      id: 'oi-neu',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      test_kode: 'DIFF-NEU',
      test_nama: 'Neutrofil Segmen',
      bagian: 'Hematologi',
      jenis_spesimen: 'Darah EDTA',
      status: 'menunggu',
    },
    {
      id: 'oi-bas',
      order_id: 'ord-2',
      no_lab: 'LAB-2026-0002',
      test_kode: 'DIFF-BAS',
      test_nama: 'Basofil',
      bagian: 'Hematologi',
      jenis_spesimen: 'Darah EDTA',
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
  const bc20sPort = 17150;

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
        {
          id: 'mindray-bc20s-30s-1',
          name: 'Mindray BC-20s / BC-30s',
          driver: 'mindray-bc20s-30s',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: bc20sPort,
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

    await waitFor(() => results.some((r) => r.test_kode === 'GDP') && orders[0].status === 'diperiksa');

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

  it('handles Mindray BC-20s/30s Base44 ORM->ORR worklist and ORU->Result with g/L conversion and tilde flags (H~N/L~N)', async () => {
    // 1. Worklist query ORM^O01 -> bridge fetches Base44 Order demographics and replies ORR^O02
    const orr = await sendMindrayBc20s30sMessage(
      '127.0.0.1',
      bc20sPort,
      buildSampleMindrayBc20s30sOrm('BC30-HEM-02', '101')
    );
    assert.match(orr, /\|ORR\^O02\|/);
    assert.match(orr, /MSA\|AA\|101/);
    assert.match(orr, /pat-3002\^\^\^\^MR/);
    assert.match(orr, /ORC\|AF\|BC30-HEM-02/);
    assert.match(orr, /OBR\|1\|BC30-HEM-02\|\|00001\^Automated Count\^99MRC/);

    // 2. Result ORU^R01 -> HGB 96 g/L (L~N) => HB 9.6 (flag 'L'), WBC 5.2 10*9/L => LEU 5200 (flag 'N'), LYM% 42.4 (H~N) => DIFF-LIM 42.4 (flag 'H')
    const ack = await sendMindrayBc20s30sMessage(
      '127.0.0.1',
      bc20sPort,
      buildSampleMindrayBc20s30sOru('BC30-HEM-02', '102')
    );
    assert.match(ack, /MSA\|AA\|102/);

    await waitFor(
      () =>
        results.some((r) => r.order_id === 'ord-2' && r.test_kode === 'HB') &&
        orders.find((o) => o.id === 'ord-2')?.status === 'diperiksa'
    );

    const hb = results.find((r) => r.order_id === 'ord-2' && r.test_kode === 'HB');
    const leu = results.find((r) => r.order_id === 'ord-2' && r.test_kode === 'LEU');
    const lim = results.find((r) => r.order_id === 'ord-2' && r.test_kode === 'DIFF-LIM');
    const neu = results.find((r) => r.order_id === 'ord-2' && r.test_kode === 'DIFF-NEU');
    const bas = results.find((r) => r.order_id === 'ord-2' && r.test_kode === 'DIFF-BAS');
    assert.equal(hb?.nilai_angka, 9.6);
    assert.equal(hb?.flag, 'L'); // L~N -> L
    assert.equal(leu?.nilai_angka, 5200);
    assert.equal(leu?.flag, 'N');
    assert.equal(lim?.nilai_angka, 42); // LYM% 42.4 rounded integer -> 42
    assert.equal(lim?.flag, 'N'); // 42 within 20-45
    assert.equal(neu?.nilai_angka, 45); // GRAN% rounded integer -> 45
    assert.equal(neu?.flag, 'N');
    assert.equal(bas, undefined); // 3-part leaves Basofil empty for manual entry
    assert.equal(orders.find((o) => o.id === 'ord-2')?.status, 'diperiksa');
  });
});
