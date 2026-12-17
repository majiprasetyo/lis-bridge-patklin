import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { BridgeStore } from '../src/db/store.ts';
import { LisForwarder, compareSpecimenOrder, parseCompactLisSampleId } from '../src/lis/forwarder.ts';

test('parseCompactLisSampleId memetakan barcode label angka/ringkas ke no. lab LIS Umum', () => {
  assert.deepEqual(parseCompactLisSampleId('261217000202'), {
    noLab: 'LK-261217-0002',
    tube: 2
  });
  assert.deepEqual(parseCompactLisSampleId('2612170002'), {
    noLab: 'LK-261217-0002'
  });
  assert.deepEqual(parseCompactLisSampleId('2612170002DAR'), {
    noLab: 'LK-261217-0002',
    barcode: 'LK-261217-0002-DAR'
  });
  assert.deepEqual(parseCompactLisSampleId('2612170002sit'), {
    noLab: 'LK-261217-0002',
    barcode: 'LK-261217-0002-SIT'
  });
  // Bukan format label ringkas
  assert.equal(parseCompactLisSampleId('261317000201'), null); // bulan 13
  assert.equal(parseCompactLisSampleId('261217000200'), null); // tabung 00
  assert.equal(parseCompactLisSampleId('0042250371'), null); // barcode alat lain (10 digit)
  assert.equal(parseCompactLisSampleId('123456'), null); // ID UA-600
  assert.equal(parseCompactLisSampleId('LK-261217-0002-DAR'), null);
});

test('compareSpecimenOrder: created_date lalu barcode, tanpa tanggal di belakang', () => {
  const list: Array<Parameters<typeof compareSpecimenOrder>[0]> = [
    {
      id: 'c',
      order_id: 'o',
      no_lab: 'LK-1',
      barcode: 'LK-1-SIT',
      created_date: '2026-12-17T01:00:00Z'
    },
    { id: 'x', order_id: 'o', no_lab: 'LK-1', barcode: 'LK-1-AAA' },
    {
      id: 'b',
      order_id: 'o',
      no_lab: 'LK-1',
      barcode: 'LK-1-EDT',
      created_date: '2026-12-17T01:00:00Z'
    },
    {
      id: 'a',
      order_id: 'o',
      no_lab: 'LK-1',
      barcode: 'LK-1-DAR',
      created_date: '2026-12-17T00:59:00Z'
    }
  ];
  assert.deepEqual(
    list.sort(compareSpecimenOrder).map((s) => s.id),
    ['a', 'b', 'c', 'x']
  );
});

test('sampel ID "261217000202" menemukan tabung ke-2 (sitrat), bukan EDTA', async () => {
  const orders = [
    {
      id: 'ord-9',
      no_lab: 'LK-261217-0002',
      patient_id: 'p',
      nama_pasien: 'UJI',
      status: 'diterima'
    }
  ];
  const specimens = [
    {
      id: 's-sit',
      order_id: 'ord-9',
      barcode: 'LK-261217-0002-SIT',
      created_date: '2026-12-17T02:00:01Z'
    },
    {
      id: 's-edt',
      order_id: 'ord-9',
      barcode: 'LK-261217-0002-EDT',
      created_date: '2026-12-17T02:00:00Z'
    },
    {
      id: 's-ser',
      order_id: 'ord-9',
      barcode: 'LK-261217-0002-SER',
      created_date: '2026-12-17T02:00:02Z'
    }
  ];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const [, , entity, entityId] = url.pathname.split('/').filter(Boolean);
    const q = JSON.parse(url.searchParams.get('q') ?? '{}') as Record<string, string>;
    const rows: Array<Record<string, unknown>> = entity === 'Order' ? orders : entity === 'Specimen' ? specimens : [];
    if (entityId) {
      const one = rows.find((r) => r.id === entityId);
      res.writeHead(one ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(one ?? { error: 'Not found' }));
      return;
    }
    const out = rows.filter((r) => Object.entries(q).every(([k, v]) => r[k] === v));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(out));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    const forwarder = new LisForwarder(
      {
        mode: 'base44',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
        apiKey: 'k',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 2,
        forwardQcResults: false
      },
      new BridgeStore(':memory:')
    );
    // biome-ignore lint/suspicious/noExplicitAny: uji metode privat
    const find = (id: string) => (forwarder as any).findBase44OrderBySampleId(id);

    const t2 = await find('261217000202');
    assert.equal(t2?.order.id, 'ord-9');
    assert.equal(t2?.specimen?.id, 's-sit');
    const t1 = await find('261217000201');
    assert.equal(t1?.specimen?.id, 's-edt');
    const kode = await find('2612170002SER');
    assert.equal(kode?.specimen?.id, 's-ser');
    const noLab = await find('2612170002');
    assert.equal(noLab?.order.id, 'ord-9');
    const luar = await find('261217000209');
    assert.equal(luar?.order.id, 'ord-9');
    assert.equal(luar?.specimen, undefined);
    assert.equal(await find('261218000101'), null);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
