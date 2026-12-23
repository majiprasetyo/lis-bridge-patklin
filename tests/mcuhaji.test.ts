import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { BridgeStore } from '../src/db/store.ts';
import { LisForwarder } from '../src/lis/forwarder.ts';
import {
  McuHajiAdapter,
  comparePersonNames,
  formatCompactMcuHajiBarcode,
  formatMcuHajiValue,
  mapToMcuHajiFlag,
  parseCompactMcuHajiBarcode,
  parseCompactMcuHajiSampleId,
  parseNameAndSeqSampleId,
  pickGenderNormalRange,
} from '../src/lis/mcuhaji.ts';
import type { LisConfig, NormalizedLabMessage } from '../src/types.ts';

test('MCU Haji formatters and parsers match production MCU Haji conventions', () => {
  assert.equal(formatMcuHajiValue('HEM-001', '13.7'), '13,7');
  assert.equal(formatMcuHajiValue('HEM-002', '5280'), '5.280');
  assert.equal(formatMcuHajiValue('HEM-003', '5.54'), '5,54');
  assert.equal(formatMcuHajiValue('HEM-004', '41.5'), '41,5');
  assert.equal(formatMcuHajiValue('HEM-005', '291000'), '291.000');
  assert.equal(formatMcuHajiValue('HEM-006', '0.9'), '1');
  assert.equal(formatMcuHajiValue('HEM-007', '2.7'), '3');
  assert.equal(formatMcuHajiValue('HEM-009', '53.2'), '53');
  assert.equal(formatMcuHajiValue('HEM-010', '36.0'), '36');
  assert.equal(formatMcuHajiValue('HEM-011', '7.2'), '7');

  assert.equal(pickGenderNormalRange('L= 13,2 – 17,3, P= 11,7 – 15,5', 'L'), 'L= 13,2 – 17,3');
  assert.equal(pickGenderNormalRange('L= 13,2 – 17,3, P= 11,7 – 15,5', 'P'), 'P= 11,7 – 15,5');
  assert.equal(pickGenderNormalRange('4.000 – 10.000', 'L'), '4.000 – 10.000');

  assert.deepEqual(parseNameAndSeqSampleId('ASEP MULYANA 037'), {
    namePart: 'ASEP MULYANA',
    seqDigits: '037',
  });
  assert.deepEqual(parseNameAndSeqSampleId('EVA FITRIYATIN 2'), {
    namePart: 'EVA FITRIYATIN',
    seqDigits: '002',
  });
  assert.deepEqual(parseNameAndSeqSampleId('IR. MUGNI 23A'), {
    namePart: 'IR MUGNI',
    seqDigits: '023',
  });
  assert.deepEqual(parseNameAndSeqSampleId('DEDEH S 22A'), {
    namePart: 'DEDEH S',
    seqDigits: '022',
  });
  assert.deepEqual(parseNameAndSeqSampleId('MASLIHATI 24 A'), {
    namePart: 'MASLIHATI',
    seqDigits: '024',
  });
  assert.deepEqual(parseNameAndSeqSampleId('NATI 017AB'), {
    namePart: 'NATI',
    seqDigits: '017',
  });
  assert.deepEqual(comparePersonNames('DENI M RAMDANI', 'DENI MUHAMAD RAMDANI'), {
    similarity: 1,
    distance: 0,
  });
  assert.ok(comparePersonNames('DENI X RAMDANI', 'DENI MUHAMAD RAMDANI').distance > 2);

  // Abbreviated trailing initial & typo matching
  assert.equal(comparePersonNames('DEDEH S', 'DEDEH SETIAWATI').similarity, 1);
  assert.equal(comparePersonNames('DEDE N', 'DEDE NURMAULUDIN S.Pd').similarity, 1);
  assert.ok(comparePersonNames('IR MUGNI', 'IR. MUGTI ROSADI').similarity >= 0.85);

  assert.equal(mapToMcuHajiFlag('N'), 'Normal');
  assert.equal(mapToMcuHajiFlag('H'), 'H');
  assert.equal(mapToMcuHajiFlag('L'), 'L');
  assert.equal(mapToMcuHajiFlag('HH'), 'Critical');
  assert.equal(mapToMcuHajiFlag('A'), 'Abnormal');
});

test('MCU Haji adapter resolves "ASEP MULYANA 037", writes Draft results, updates items, and never overwrites locked results', async () => {
  const createdResults: Array<Record<string, unknown>> = [];
  const updatedItems: Array<{ id: string; body: Record<string, unknown> }> = [];
  const updatedResults: Array<{ id: string; body: Record<string, unknown> }> = [];

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;

    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') {
      res.end(JSON.stringify([]));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      const q = JSON.parse(url.searchParams.get('q') ?? '{}');
      if (q.jemaah_id === 'jmh-1') {
        res.end(
          JSON.stringify([
            {
              id: 'pend-1',
              id_pendaftaran: 'PM-1448-0912-037',
              jemaah_id: 'jmh-1',
              nomor_registrasi: 'MCU-1448-0912-037',
              tanggal_registrasi: '2026-12-09',
              puskesmas_pengirim: 'CIBATU',
              status: 'Pemeriksaan Berlangsung',
            },
          ])
        );
        return;
      }
      res.end(JSON.stringify([]));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      res.end(
        JSON.stringify([
          {
            id: 'jmh-1',
            id_jemaah: 'JMH-1448-0811',
            nama_jemaah: 'ASEP MULYANA',
            jenis_kelamin: 'L',
            puskesmas: 'CIBATU',
          },
        ])
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      res.end(
        JSON.stringify([
          {
            id: 'mt-hb',
            kode: 'HEM-001',
            name: 'Hemoglobin',
            category: 'Hematologi',
            unit: 'g/dL',
            normal_range: 'L= 13,2 – 17,3, P= 11,7 – 15,5',
            method: 'Impedance',
          },
          {
            id: 'mt-wbc',
            kode: 'HEM-002',
            name: 'Hitung Jumlah Leukosit',
            category: 'Hematologi',
            unit: '/µL',
            normal_range: '4.000 – 10.000',
            method: 'Impedance',
          },
          {
            id: 'mt-plt',
            kode: 'HEM-005',
            name: 'Hitung Jumlah Trombosit',
            category: 'Hematologi',
            unit: '/µL',
            normal_range: '150.000 – 400.000',
            method: 'Impedance',
          },
        ])
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      res.end(
        JSON.stringify([
          { id: 'item-hb', pendaftaran_id: 'pend-1', test_id: 'mt-hb', kode: 'HEM-001', nama: 'Hemoglobin', kelompok: 'Hematologi', status: 'Belum' },
          { id: 'item-wbc', pendaftaran_id: 'pend-1', test_id: 'mt-wbc', kode: 'HEM-002', nama: 'Hitung Jumlah Leukosit', kelompok: 'Hematologi', status: 'Valid' },
          { id: 'item-plt', pendaftaran_id: 'pend-1', test_id: 'mt-plt', kode: 'HEM-005', nama: 'Hitung Jumlah Trombosit', kelompok: 'Hematologi', status: 'Dalam pemeriksaan' },
        ])
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') {
      res.end(
        JSON.stringify([
          // WBC is already verified & locked -> MUST NOT be overwritten
          { id: 'tr-wbc', registration_id: 'pend-1', test_id: 'mt-wbc', test_name: 'Hitung Jumlah Leukosit', status: 'Terverifikasi', is_locked: true },
        ])
      );
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      createdResults.push(body);
      res.end(JSON.stringify({ id: 'tr-new-' + createdResults.length, ...body }));
      return;
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/api/entities/TestResult/')) {
      updatedResults.push({ id: url.pathname.split('/').pop()!, body });
      res.end(JSON.stringify({ id: url.pathname.split('/').pop(), ...body }));
      return;
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/api/entities/MCUPemeriksaanItem/')) {
      updatedItems.push({ id: url.pathname.split('/').pop()!, body });
      res.end(JSON.stringify({ id: url.pathname.split('/').pop(), ...body }));
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ detail: 'Not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const adapter = new McuHajiAdapter();
    const cfg: LisConfig = {
      mode: 'mcuhaji',
      base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
      bridgeOperatorEmail: 'bridge@labkespurwakarta.com',
      mcuHajiResultStatus: 'Draft',
      resultEndpointUrl: '',
      orderQueryEndpointUrl: '',
      apiKey: 'test-token',
      timeoutMs: 5000,
      retryIntervalMs: 5000,
      maxRetries: 3,
      forwardQcResults: false,
    };

    const msg: NormalizedLabMessage = {
      instrumentId: 'sysmex-xn330-1',
      instrumentName: 'Sysmex XN-330',
      driver: 'sysmex-xn330',
      protocol: 'ASTM',
      receivedAt: new Date().toISOString(),
      sampleId: 'ASEP MULYANA 037',
      isQc: false,
      comments: [],
      deviceMetadata: {},
      items: [
        { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '13.7', unit: 'g/dL', abnormalFlag: 'N', valueType: 'numeric', completedAt: '20261209125138', unmapped: false },
        { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '5280', unit: '/mm3', abnormalFlag: 'N', valueType: 'numeric', completedAt: '20261209125138', unmapped: false },
        { rawCode: 'PLT', lisCode: 'TROM', name: 'Trombosit', value: '291000', unit: '/mm3', abnormalFlag: 'N', valueType: 'numeric', completedAt: '20261209125138', unmapped: false },
      ],
    };

    const fetchJson = async (u: string, init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }) => {
      const r = await fetch(u, {
        method: init.method,
        headers: { 'content-type': 'application/json', authorization: 'Bearer test-token' },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      const json = await r.json();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { status: r.status, json };
    };

    const out = await adapter.deliverMessage(cfg, msg, fetchJson);
    assert.equal(out.nomorRegistrasi, 'MCU-1448-0912-037');
    assert.equal(out.writtenCount, 2); // HB + PLT
    assert.equal(out.skippedLockedCount, 1); // WBC skipped because locked/verified
    assert.equal(updatedResults.length, 0);

    assert.equal(createdResults.length, 2);
    const hb = createdResults.find((r) => r.test_name === 'Hemoglobin');
    assert.ok(hb);
    assert.equal(hb.result_value, '13,7');
    assert.equal(hb.normal_range, 'L= 13,2 – 17,3');
    assert.equal(hb.status, 'Draft');
    assert.equal(hb.flag, 'Normal');
    assert.equal(hb.registration_number, 'MCU-1448-0912-037');

    const plt = createdResults.find((r) => r.test_name === 'Hitung Jumlah Trombosit');
    assert.ok(plt);
    assert.equal(plt.result_value, '291.000');
    assert.equal(plt.unit, '/µL');
    assert.equal(plt.status, 'Draft');

    assert.equal(updatedItems.length, 2);
    assert.ok(updatedItems.every((u) => u.body.status === 'Hasil tersedia'));
  } finally {
    server.close();
  }
});

test('Safe fuzzy matching tolerates minor typos with matching sequence, rejects wrong names and ambiguous candidates', async () => {
  const evaCmp = comparePersonNames('EVA FITRIATIN', 'EVA FITRIYATIN');
  assert.equal(evaCmp.distance, 1);
  assert.ok(evaCmp.similarity >= 0.9);

  const truncCmp = comparePersonNames('ASEP GUMILR', 'ASEP GUMILAR, DRS. MSI');
  assert.equal(truncCmp.distance, 1);
  assert.ok(truncCmp.similarity >= 0.9);

  const wrongCmp = comparePersonNames('ORANG LAIN', 'EVA FITRIYATIN');
  assert.ok(wrongCmp.similarity < 0.5);

  const created: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      return res.end(
        JSON.stringify([
          { id: 'j-eva', nama_jemaah: 'EVA FITRIYATIN', jenis_kelamin: 'P', puskesmas: 'MUNJULJAYA' },
          { id: 'j-siti1', nama_jemaah: 'SITI AMINAH', jenis_kelamin: 'P', puskesmas: 'CIBATU' },
          { id: 'j-siti2', nama_jemaah: 'SITI AMINA', jenis_kelamin: 'P', puskesmas: 'CIBATU' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      const q = JSON.parse(url.searchParams.get('q') ?? '{}');
      if (q.jemaah_id === 'j-eva') {
        return res.end(JSON.stringify([{ id: 'p-eva', jemaah_id: 'j-eva', nomor_registrasi: 'MCU-1448-1012-002', tanggal_registrasi: '2026-12-10' }]));
      }
      if (q.jemaah_id === 'j-siti1') {
        return res.end(JSON.stringify([{ id: 'p-s1', jemaah_id: 'j-siti1', nomor_registrasi: 'MCU-1448-1012-005', tanggal_registrasi: '2026-12-10' }]));
      }
      if (q.jemaah_id === 'j-siti2') {
        return res.end(JSON.stringify([{ id: 'p-s2', jemaah_id: 'j-siti2', nomor_registrasi: 'MCU-1448-1012-005', tanggal_registrasi: '2026-12-10' }]));
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([
          { id: 'mt-uri-eri', kode: 'URI-015', name: 'Eri', unit: '/LPB', category: 'Urine Lengkap' },
          { id: 'mt-hb', kode: 'HEM-001', name: 'Hemoglobin', unit: 'g/dL', category: 'Hematologi' },
          { id: 'mt-rbc', kode: 'HEM-003', name: 'Hitung Jumlah Eritrosit', unit: 'juta/µL', category: 'Hematologi' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      return res.end(
        JSON.stringify([
          // Urine "Eri" listed BEFORE HEM-003 to ensure blood RBC (lisCode="ERI") NEVER collides with URI-015
          { id: 'i-uri-eri', pendaftaran_id: 'p-eva', test_id: 'mt-uri-eri', kode: 'URI-015', nama: 'Eri', kelompok: 'Urine Lengkap', status: 'Belum' },
          { id: 'i-hb', pendaftaran_id: 'p-eva', test_id: 'mt-hb', kode: 'HEM-001', nama: 'Hemoglobin', kelompok: 'Hematologi', status: 'Belum' },
          { id: 'i-rbc', pendaftaran_id: 'p-eva', test_id: 'mt-rbc', kode: 'HEM-003', nama: 'Hitung Jumlah Eritrosit', kelompok: 'Hematologi', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      created.push(body);
      return res.end(JSON.stringify({ id: 'tr-1', ...body }));
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/api/entities/MCUPemeriksaanItem/')) {
      return res.end(JSON.stringify({ ok: true }));
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const adapter = new McuHajiAdapter();
    const cfg: LisConfig = {
      mode: 'mcuhaji',
      base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
      mcuHajiResultStatus: 'Draft',
      resultEndpointUrl: '',
      orderQueryEndpointUrl: '',
      apiKey: 'tok',
      timeoutMs: 5000,
      retryIntervalMs: 5000,
      maxRetries: 3,
      forwardQcResults: false,
    };
    const fetchJson = async (u: string, init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }) => {
      const r = await fetch(u, {
        method: init.method,
        headers: { 'content-type': 'application/json' },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      return { status: r.status, json: await r.json() };
    };
    const mkMsg = (sampleId: string): NormalizedLabMessage => ({
      instrumentId: 'sysmex-xn330-1',
      instrumentName: 'Sysmex XN-330',
      driver: 'sysmex-xn330',
      protocol: 'ASTM',
      receivedAt: '2026-12-10T07:00:00.000Z',
      sampleId,
      isQc: false,
      comments: [],
      deviceMetadata: {},
      items: [
        { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '12.5', unit: 'g/dL', valueType: 'numeric', completedAt: '20261210090000', unmapped: false },
        { rawCode: 'RBC', lisCode: 'ERI', name: 'Eritrosit', value: '4.85', unit: 'juta/mm3', valueType: 'numeric', completedAt: '20261210090000', unmapped: false },
      ],
    });

    // 1. Typo "EVA FITRIATIN 002" matches EVA FITRIYATIN (MCU-1448-1012-002) with fuzzy note AND writes HEM-003 (not URI-015 "Eri")
    const out = await adapter.deliverMessage(cfg, mkMsg('EVA FITRIATIN 002'), fetchJson);
    assert.equal(out.nomorRegistrasi, 'MCU-1448-1012-002');
    assert.equal(created.length, 2);
    assert.ok(created.some((r) => r.test_name === 'Hitung Jumlah Eritrosit' && r.result_value === '4,85'));
    assert.match(String(created[0].notes), /Cocok fuzzy.*EVA FITRIATIN 002.*EVA FITRIYATIN.*cek manual/);

    // 2. Totally different name with same -002 must NOT match EVA FITRIYATIN
    await assert.rejects(
      () => adapter.deliverMessage(cfg, mkMsg('ORANG LAIN 002'), fetchJson),
      /tidak ditemukan/
    );

    // 3. Ambiguous fuzzy match (two near-identical names on same seq -005) must be rejected safely
    await assert.rejects(
      () => adapter.deliverMessage(cfg, mkMsg('SITI AMINAA 005'), fetchJson),
      /mirip dengan lebih dari 1 jemaah/
    );
  } finally {
    server.close();
  }
});

test('BridgeStore.updateOutboxSampleIdAndRequeue updates sampleId, preserves originalSampleId, and requeues', () => {
  const store = new BridgeStore(':memory:');
  try {
    const saved = store.saveLabResult(
      {
        instrumentId: 'sysmex-xn330-1',
        instrumentName: 'Sysmex XN-330',
        driver: 'sysmex-xn330',
        protocol: 'ASTM',
        receivedAt: new Date().toISOString(),
        sampleId: 'TYPO PARAH 002',
        isQc: false,
        items: [],
        comments: [],
        deviceMetadata: {},
      },
      false
    );
    store.markOutboxRetry(saved.outboxId, 10, 10, 'tidak ditemukan', 60_000);

    const updated = store.updateOutboxSampleIdAndRequeue(saved.outboxId, 'MCU-1448-1012-002');
    assert.equal(updated.sampleId, 'MCU-1448-1012-002');

    const rows = store.listResults(5);
    assert.equal(rows[0].sample_id, 'MCU-1448-1012-002');
    assert.equal(rows[0].outbox_status, 'PENDING');
    assert.equal(rows[0].attempts, 0);
    const payload = JSON.parse(rows[0].payload_json) as NormalizedLabMessage;
    assert.equal(payload.sampleId, 'MCU-1448-1012-002');
    assert.equal(payload.deviceMetadata.originalSampleId, 'TYPO PARAH 002');
  } finally {
    store.close();
  }
});

test('Dual mode routes LK-... and unprefixed general patients to LIS Umum (with DIFF-BAT 100%) and MCU-... to MCU Haji Base44', async () => {
  const mcuResults: Array<Record<string, unknown>> = [];
  const generalResults: Array<Record<string, unknown>> = [];

  const mcuServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      const q = JSON.parse(url.searchParams.get('q') ?? '{}');
      if (q.nomor_registrasi === 'MCU-1448-1112-003') {
        return res.end(JSON.stringify([{ id: 'p-mcu', jemaah_id: 'j-mcu', nomor_registrasi: 'MCU-1448-1112-003' }]));
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j-mcu') {
      return res.end(JSON.stringify({ id: 'j-mcu', nama_jemaah: 'HERI WURYANTO', jenis_kelamin: 'L' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      return res.end(JSON.stringify([{ id: 'j-mcu', nama_jemaah: 'HERI WURYANTO', jenis_kelamin: 'L' }]));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(JSON.stringify([{ id: 'mt-hb', kode: 'HEM-001', name: 'Hemoglobin', unit: 'g/dL', category: 'Hematologi' }]));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      return res.end(JSON.stringify([{ id: 'mi-hb', pendaftaran_id: 'p-mcu', test_id: 'mt-hb', kode: 'HEM-001', nama: 'Hemoglobin', status: 'Belum' }]));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      mcuResults.push(body);
      return res.end(JSON.stringify({ id: 'tr-mcu-' + mcuResults.length, ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.statusCode = 404;
    res.end('{}');
  });

  const generalServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Specimen') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/Order') {
      const q = url.searchParams.has('q') ? JSON.parse(url.searchParams.get('q')!) : {};
      const ord = { id: 'ord-1', no_lab: 'LK-261213-0002', patient_id: 'pat-1', nama_pasien: 'M AJI PRASETYO', status: 'diterima' };
      if (!q.no_lab || q.no_lab === 'LK-261213-0002') {
        return res.end(JSON.stringify([ord]));
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/OrderItem') {
      return res.end(
        JSON.stringify([
          { id: 'oi-hb', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'HB', test_nama: 'Hemoglobin', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-bas', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-BAS', test_nama: 'Basofil', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-eos', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-EOS', test_nama: 'Eosinofil', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-bat', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-BAT', test_nama: 'Netrofil Batang', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-neu', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-NEU', test_nama: 'Neutrofil Segmen', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-lim', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-LIM', test_nama: 'Limfosit', bagian: 'Hematologi', status: 'menunggu' },
          { id: 'oi-mon', order_id: 'ord-1', no_lab: 'LK-261213-0002', test_kode: 'DIFF-MON', test_nama: 'Monosit', bagian: 'Hematologi', status: 'menunggu' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/Result') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/Result') {
      generalResults.push(body);
      return res.end(JSON.stringify({ id: 'res-gen-' + generalResults.length, ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.statusCode = 404;
    res.end('{}');
  });

  await Promise.all([
    new Promise<void>((r) => mcuServer.listen(0, '127.0.0.1', () => r())),
    new Promise<void>((r) => generalServer.listen(0, '127.0.0.1', () => r())),
  ]);
  const mcuPort = (mcuServer.address() as { port: number }).port;
  const genPort = (generalServer.address() as { port: number }).port;
  const store = new BridgeStore(':memory:');

  try {
    const cfg: LisConfig = {
      mode: 'dual',
      base44ApiBaseUrl: `http://127.0.0.1:${mcuPort}/api/entities`,
      apiKey: 'mcu-key',
      bridgeOperatorEmail: 'bridge@labkespurwakarta.com',
      mcuHajiResultStatus: 'Draft',
      generalLis: {
        apiBaseUrl: `http://127.0.0.1:${genPort}/api/entities`,
        apiKey: 'gen-key',
        bridgeOperatorEmail: 'bridge@labkespurwakarta.com',
      },
      resultEndpointUrl: '',
      orderQueryEndpointUrl: '',
      timeoutMs: 5000,
      retryIntervalMs: 5000,
      maxRetries: 3,
      forwardQcResults: false,
    };

    const forwarder = new LisForwarder(cfg, store);
    const baseItems: NormalizedLabMessage['items'] = [
      { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '14.2', unit: 'g/dL', valueType: 'numeric', unmapped: false },
      { rawCode: 'BASO%', lisCode: 'DIFF-BAS', name: 'Basofil', value: '0.2', unit: '%', valueType: 'numeric', unmapped: false },
      { rawCode: 'EO%', lisCode: 'DIFF-EOS', name: 'Eosinofil', value: '1.2', unit: '%', valueType: 'numeric', unmapped: false },
      { rawCode: 'NEUT%', lisCode: 'DIFF-NEU', name: 'Neutrofil Segmen', value: '68.1', unit: '%', valueType: 'numeric', unmapped: false },
      { rawCode: 'LYMPH%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '24.1', unit: '%', valueType: 'numeric', unmapped: false },
      { rawCode: 'MONO%', lisCode: 'DIFF-MON', name: 'Monosit', value: '6.1', unit: '%', valueType: 'numeric', unmapped: false },
    ];
    const mkMsg = (sampleId: string): NormalizedLabMessage => ({
      instrumentId: 'sysmex-xn330-1',
      instrumentName: 'Sysmex XN-330',
      driver: 'sysmex-xn330',
      protocol: 'ASTM',
      receivedAt: new Date().toISOString(),
      sampleId,
      isQc: false,
      comments: [],
      deviceMetadata: {},
      items: baseItems,
    });

    // 1. MCU-... -> MCU Haji only
    store.saveLabResult(mkMsg('MCU-1448-1112-003'), false);
    // 2. LK-... -> General LIS only (including DIFF-BAT = 1 so total = 100!)
    store.saveLabResult(mkMsg('LK-261213-0002'), false);
    // 3. Unprefixed general patient name -> fallback from MCU Haji to General LIS!
    store.saveLabResult(mkMsg('M AJI PRASETYO 002'), false);

    await forwarder.flushOnce();

    assert.equal(mcuResults.length, 1);
    assert.equal(mcuResults[0].registration_number, 'MCU-1448-1112-003');
    // 2 general deliveries * 7 items (HB + 6 diff including DIFF-BAT) = 14
    assert.equal(generalResults.length, 14);
    const diffBat = generalResults.find((r) => r.test_kode === 'DIFF-BAT');
    assert.ok(diffBat);
    assert.equal(diffBat.nilai_angka, 1);
    assert.equal(store.getSummaryStats().sentOutbox, 3);
  } finally {
    store.close();
    mcuServer.close();
    generalServer.close();
  }
});

test('Glukosa 2 Jam PP (2PP / 2JPP) strips phase tag, routes to KIM-002 (including blank-kode items), matches initials/active only, and rejects old Selesai CUCU', async () => {
  // 1. Parser must NOT misread "2PP"/"2JPP" as sequence digits "002"
  assert.deepEqual(parseNameAndSeqSampleId('ELA N 2PP'), {
    namePart: 'ELA N',
    glucosePhase: 'G2PP',
  });
  assert.deepEqual(parseNameAndSeqSampleId('NUNUG 2PP'), {
    namePart: 'NUNUG',
    glucosePhase: 'G2PP',
  });
  assert.deepEqual(parseNameAndSeqSampleId('SRI SULASTRI 2JPP'), {
    namePart: 'SRI SULASTRI',
    glucosePhase: 'G2PP',
  });
  assert.deepEqual(parseNameAndSeqSampleId('TATSA 2JPP'), {
    namePart: 'TATSA',
    glucosePhase: 'G2PP',
  });

  const created: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      return res.end(
        JSON.stringify([
          { id: 'j-ela', nama_jemaah: 'ELA NURLELA', jenis_kelamin: 'P' },
          { id: 'j-nunug', nama_jemaah: 'NUNUG NUGRAHA', jenis_kelamin: 'L' },
          { id: 'j-sri', nama_jemaah: 'SRI SULASTRI', jenis_kelamin: 'P' },
          { id: 'j-tatsa', nama_jemaah: 'TATSA AKSARANI ARTILUHUNG', jenis_kelamin: 'P' },
          { id: 'j-cucu-old', nama_jemaah: 'CUCU MARYAM', jenis_kelamin: 'P' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      if (q.jemaah_id === 'j-ela') return res.end(JSON.stringify([{ id: 'p-ela', jemaah_id: 'j-ela', nomor_registrasi: 'MCU-1448-1612-007', tanggal_registrasi: '2026-12-16', status: 'Sudah Terdaftar' }]));
      if (q.jemaah_id === 'j-nunug') return res.end(JSON.stringify([{ id: 'p-nunug', jemaah_id: 'j-nunug', nomor_registrasi: 'MCU-1448-1612-006', tanggal_registrasi: '2026-12-16', status: 'Sudah Terdaftar' }]));
      if (q.jemaah_id === 'j-sri') return res.end(JSON.stringify([{ id: 'p-sri', jemaah_id: 'j-sri', nomor_registrasi: 'MCU-1448-1612-002', tanggal_registrasi: '2026-12-16', status: 'Sudah Terdaftar' }]));
      if (q.jemaah_id === 'j-tatsa') return res.end(JSON.stringify([{ id: 'p-tatsa', jemaah_id: 'j-tatsa', nomor_registrasi: 'MCU-1448-1512-004', tanggal_registrasi: '2026-12-15', status: 'Sudah Terdaftar' }]));
      if (q.jemaah_id === 'j-cucu-old') return res.end(JSON.stringify([{ id: 'p-cucu', jemaah_id: 'j-cucu-old', nomor_registrasi: 'MCU-1448-0038', tanggal_registrasi: '2026-10-19', status: 'Selesai' }]));
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([
          { id: 'mt-gdp', kode: 'KIM-001', name: 'Glukosa Puasa', unit: 'mg/dL', category: 'Kimia Klinik' },
          { id: 'mt-g2pp', kode: 'KIM-002', name: 'Glukosa 2 Jam PP', unit: 'mg/dL', category: 'Kimia Klinik' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      if (q.pendaftaran_id === 'p-sri') {
        // Real bug case: Sri Sulastri has BLANK kode on Glukosa Puasa & Glukosa 2 Jam PP
        return res.end(
          JSON.stringify([
            { id: 'i-sri-gdp', pendaftaran_id: 'p-sri', kode: '', nama: 'Glukosa Puasa', kelompok: 'Kimia Klinik', status: 'Belum' },
            { id: 'i-sri-g2pp', pendaftaran_id: 'p-sri', kode: '', nama: 'Glukosa 2 Jam PP', kelompok: 'Kimia Klinik', status: 'Belum' },
          ])
        );
      }
      return res.end(
        JSON.stringify([
          { id: `i-${q.pendaftaran_id}-gdp`, pendaftaran_id: q.pendaftaran_id, test_id: 'mt-gdp', kode: 'KIM-001', nama: 'Glukosa Puasa', kelompok: 'Kimia Klinik', status: 'Hasil tersedia' },
          { id: `i-${q.pendaftaran_id}-g2pp`, pendaftaran_id: q.pendaftaran_id, test_id: 'mt-g2pp', kode: 'KIM-002', nama: 'Glukosa 2 Jam PP', kelompok: 'Kimia Klinik', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      created.push(body);
      return res.end(JSON.stringify({ id: `tr-${created.length}`, ...body }));
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/api/entities/MCUPemeriksaanItem/')) {
      return res.end(JSON.stringify({ ok: true }));
    }
    res.statusCode = 404;
    res.end('{}');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const adapter = new McuHajiAdapter();
    const cfg: LisConfig = {
      mode: 'mcuhaji',
      base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
      mcuHajiResultStatus: 'Draft',
      resultEndpointUrl: '',
      orderQueryEndpointUrl: '',
      apiKey: 'tok',
      timeoutMs: 5000,
      retryIntervalMs: 5000,
      maxRetries: 3,
      forwardQcResults: false,
    };
    const fetchJson = async (u: string, init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }) => {
      const r = await fetch(u, {
        method: init.method,
        headers: { 'content-type': 'application/json' },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      return { status: r.status, json: await r.json() };
    };
    const mkGluMsg = (sampleId: string, val: string): NormalizedLabMessage => ({
      instrumentId: 'mindray-bs-chem-1',
      instrumentName: 'Mindray BS Chemistry Analyzer',
      driver: 'mindray-bs-chem',
      protocol: 'HL7-MLLP',
      receivedAt: '2026-12-16T06:23:52.000Z',
      sampleId,
      isQc: false,
      comments: [],
      deviceMetadata: {},
      items: [
        {
          rawCode: 'Glucose (GOD-POD Method)',
          lisCode: 'GDS',
          lisCodeAliases: ['GDP', 'G2PP'],
          name: 'Glukosa',
          value: val,
          unit: 'mg/dL',
          valueType: 'numeric',
          completedAt: '20261216132300',
          unmapped: false,
        },
      ],
    });

    const r1 = await adapter.deliverMessage(cfg, mkGluMsg('ELA N 2PP', '100.1'), fetchJson);
    assert.equal(r1.nomorRegistrasi, 'MCU-1448-1612-007');
    const r2 = await adapter.deliverMessage(cfg, mkGluMsg('NUNUG 2PP', '110.9'), fetchJson);
    assert.equal(r2.nomorRegistrasi, 'MCU-1448-1612-006');
    const r3 = await adapter.deliverMessage(cfg, mkGluMsg('SRI SULASTRI 2JPP', '178.2'), fetchJson);
    assert.equal(r3.nomorRegistrasi, 'MCU-1448-1612-002');
    const r4 = await adapter.deliverMessage(cfg, mkGluMsg('TATSA 2JPP', '91.7'), fetchJson);
    assert.equal(r4.nomorRegistrasi, 'MCU-1448-1512-004');

    // ALL 4 must be written specifically to "Glukosa 2 Jam PP" (NOT Glukosa Puasa!)
    assert.equal(created.length, 4);
    assert.deepEqual(
      created.map((c) => [c.registration_number, c.test_name, c.result_value]),
      [
        ['MCU-1448-1612-007', 'Glukosa 2 Jam PP', '100,1'],
        ['MCU-1448-1612-006', 'Glukosa 2 Jam PP', '110,9'],
        ['MCU-1448-1612-002', 'Glukosa 2 Jam PP', '178,2'],
        ['MCU-1448-1512-004', 'Glukosa 2 Jam PP', '91,7'],
      ]
    );

    // 5. "CUCU 2PP" must NOT wrongly match an old completed ("Selesai") October patient "CUCU MARYAM"
    await assert.rejects(
      () => adapter.deliverMessage(cfg, mkGluMsg('CUCU 2PP', '79.3'), fetchJson),
      /tidak ditemukan/
    );
  } finally {
    server.close();
  }
});

test('Mindray UA-600T numeric Sample ID (000001) safely matches today tail sequence on LIS Umum & MCU Haji and guards collisions', async () => {
  const mcuPosted: Array<Record<string, unknown>> = [];
  const genPosted: Array<Record<string, unknown>> = [];

  const mcuServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      return res.end(
        JSON.stringify([
          { id: 'j-2', nama_jemaah: 'SITI HAWA', jenis_kelamin: 'P' },
          { id: 'j-3', nama_jemaah: 'AHMAD YANI', jenis_kelamin: 'L' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j-2') {
      return res.end(JSON.stringify({ id: 'j-2', nama_jemaah: 'SITI HAWA', jenis_kelamin: 'P' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j-3') {
      return res.end(JSON.stringify({ id: 'j-3', nama_jemaah: 'AHMAD YANI', jenis_kelamin: 'L' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      const all = [
        { id: 'p-2', jemaah_id: 'j-2', nomor_registrasi: 'MCU-1448-1712-002', tanggal_registrasi: '2026-12-17', status: 'Sudah Terdaftar' },
        { id: 'p-3', jemaah_id: 'j-3', nomor_registrasi: 'MCU-1448-1712-003', tanggal_registrasi: '2026-12-17', status: 'Sudah Terdaftar' },
      ];
      if (q.nomor_registrasi) return res.end(JSON.stringify(all.filter((p) => p.nomor_registrasi === q.nomor_registrasi)));
      if (q.tanggal_registrasi) return res.end(JSON.stringify(all.filter((p) => p.tanggal_registrasi === q.tanggal_registrasi)));
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([
          { id: 'mt-u-ph', kode: 'URI-006', name: 'pH', category: 'Urine Lengkap' },
          { id: 'mt-led', kode: 'HEM-012', name: 'LED', unit: 'mm/jam', category: 'Hematologi' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      return res.end(
        JSON.stringify([
          { id: `mi-${q.pendaftaran_id}-ph`, pendaftaran_id: q.pendaftaran_id, test_id: 'mt-u-ph', kode: 'URI-006', nama: 'pH', status: 'Belum' },
          { id: `mi-${q.pendaftaran_id}-led`, pendaftaran_id: q.pendaftaran_id, test_id: 'mt-led', kode: 'HEM-012', nama: 'LED', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      mcuPosted.push(body);
      return res.end(JSON.stringify({ id: `tr-${mcuPosted.length}`, ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.end('[]');
  });

  const genServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');

    const orders = [
      { id: 'o-1', no_lab: 'LK-261217-0001', patient_id: 'pat-1', nama_pasien: 'BUDI UMUM', tgl_order: '2026-12-17', status: 'diterima' },
      // Order #0002 has Hematology ONLY (no Urine!) -> must NOT collide with MCU-1448-1712-002!
      { id: 'o-2', no_lab: 'LK-261217-0002', patient_id: 'pat-2', nama_pasien: 'DARAH ONLY', tgl_order: '2026-12-17', status: 'diterima' },
      // Order #0003 has Urine -> collides with MCU-1448-1712-003 when sampleId is bare "000003"!
      { id: 'o-3', no_lab: 'LK-261217-0003', patient_id: 'pat-3', nama_pasien: 'RINA UMUM', tgl_order: '2026-12-17', status: 'diterima' },
    ];
    if (req.method === 'GET' && url.pathname === '/api/entities/Specimen') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/Order') {
      if (q.no_lab) return res.end(JSON.stringify(orders.filter((o) => o.no_lab === q.no_lab)));
      if (q.tgl_order) return res.end(JSON.stringify(orders.filter((o) => o.tgl_order === q.tgl_order)));
      return res.end(JSON.stringify(orders));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/OrderItem') {
      if (q.order_id === 'o-1' || q.order_id === 'o-3') {
        const noLab = q.order_id === 'o-1' ? 'LK-261217-0001' : 'LK-261217-0003';
        return res.end(
          JSON.stringify([
            { id: `oi-${q.order_id}-ph`, order_id: q.order_id, no_lab: noLab, test_kode: 'U-PH', test_nama: 'pH Urine', status: 'menunggu' },
            { id: `oi-${q.order_id}-led`, order_id: q.order_id, no_lab: noLab, test_kode: 'LED', test_nama: 'Laju Endap Darah', status: 'menunggu' },
          ])
        );
      }
      if (q.order_id === 'o-2') {
        return res.end(JSON.stringify([{ id: 'oi-o2-hb', order_id: 'o-2', no_lab: 'LK-261217-0002', test_kode: 'HB', test_nama: 'Hemoglobin', status: 'menunggu' }]));
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/Result') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/Result') {
      genPosted.push(body);
      return res.end(JSON.stringify({ id: `r-${genPosted.length}`, ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.end('[]');
  });

  await new Promise<void>((r) => mcuServer.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => genServer.listen(0, '127.0.0.1', () => r()));
  const mcuPort = (mcuServer.address() as { port: number }).port;
  const genPort = (genServer.address() as { port: number }).port;
  const store = new BridgeStore(':memory:');

  try {
    const forwarder = new LisForwarder(
      {
        mode: 'dual',
        base44ApiBaseUrl: `http://127.0.0.1:${mcuPort}/api/entities`,
        apiKey: 'mcu-k',
        generalLis: { apiBaseUrl: `http://127.0.0.1:${genPort}/api/entities`, apiKey: 'gen-k' },
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: false,
      },
      store
    );

    const mkUrineMsg = (sampleId: string, ph: string): NormalizedLabMessage => ({
      instrumentId: 'mindray-ua600-1',
      instrumentName: 'Mindray UA-600T',
      driver: 'mindray-ua600',
      protocol: 'ASCII-STREAM',
      receivedAt: '2026-12-17T02:00:00.000Z',
      sampleId,
      sampleType: 'URINE',
      isQc: false,
      comments: [],
      deviceMetadata: { measuredAt: '2026-12-17 09:00:00' },
      items: [{ rawCode: 'PH', lisCode: 'U-PH', name: 'pH Urine', value: ph, valueType: 'numeric', unmapped: false }],
    });

    // 1. "000001" -> matches LK-261217-0001 (LIS Umum) unambiguously
    store.saveLabResult(mkUrineMsg('000001', '6.0'), false);
    // 2. "000002" -> matches MCU-1448-1712-002 unambiguously (LK-...-0002 has no Urine tests!)
    store.saveLabResult(mkUrineMsg('000002', '6.5'), false);
    // 3. "000003" -> collides between LK-261217-0003 and MCU-1448-1712-003 -> must FAIL safely!
    const ambig = store.saveLabResult(mkUrineMsg('000003', '7.0'), false);
    // 4. Lab digit-length convention: 2 digits ("03") -> LIS Umum only, 3 digits ("003") -> MCU Haji only (zero collision!)
    store.saveLabResult(mkUrineMsg('03', '5.5'), false);
    store.saveLabResult(mkUrineMsg('003', '7.5'), false);
    // 5. Also verify 6-digit prefix fallback ("100003" -> LIS Umum, "200003" -> MCU Haji)
    store.saveLabResult(mkUrineMsg('100003', '5.0'), false);
    store.saveLabResult(mkUrineMsg('200003', '8.0'), false);

    // 6. Caretium XC-A30 numeric Sample ID: "01" (2-digit) -> LIS Umum LED, "002" (3-digit) -> MCU Haji HEM-012
    const mkLedMsg = (sampleId: string, led: string): NormalizedLabMessage => ({
      instrumentId: 'caretium-xca30-1',
      instrumentName: 'Caretium XC-A30',
      driver: 'caretium-xca30',
      protocol: 'ASCII-STREAM',
      receivedAt: '2026-12-17T04:00:00.000Z',
      sampleId,
      sampleType: 'WHOLE_BLOOD',
      isQc: false,
      comments: [],
      deviceMetadata: { measuredAt: '2026-12-17 11:00:00', holeNo: '3' },
      items: [{ rawCode: 'ESR', lisCode: 'LED', name: 'Laju Endap Darah', value: led, unit: 'mm/jam', valueType: 'numeric', unmapped: false }],
    });
    store.saveLabResult(mkLedMsg('01', '37'), false);
    store.saveLabResult(mkLedMsg('002', '10'), false);

    await forwarder.flushOnce();

    assert.deepEqual(
      genPosted.map((r) => [r.no_lab, r.test_kode, r.nilai_teks]),
      [
        ['LK-261217-0001', 'U-PH', '6.0'],
        ['LK-261217-0003', 'U-PH', '5.5'],
        ['LK-261217-0003', 'U-PH', '5.0'],
        ['LK-261217-0001', 'LED', '37'],
      ]
    );
    assert.deepEqual(
      mcuPosted.map((r) => [r.registration_number, r.test_name, r.result_value]),
      [
        ['MCU-1448-1712-002', 'pH', '6,5'],
        ['MCU-1448-1712-003', 'pH', '7,5'],
        ['MCU-1448-1712-003', 'pH', '8,0'],
        ['MCU-1448-1712-002', 'LED', '10'],
      ]
    );

    const rows = store.listResults(10);
    const ambigRow = rows.find((r) => r.outbox_id === ambig.outboxId);
    assert.equal(ambigRow?.outbox_status, 'FAILED');
    assert.match(ambigRow?.last_error ?? '', /cocok ke 2 pasien Urinalisis.*LK-261217-0003.*MCU-1448-1712-003/);
  } finally {
    store.close();
    mcuServer.close();
    genServer.close();
  }
});

test('Compact MCU Haji barcodes (14481812018 / 448-1812-018) resolve MCU-1448-1812-018 for both delivery and BS-240 worklist lookup', async () => {
  assert.equal(parseCompactMcuHajiSampleId('14481812018'), 'MCU-1448-1812-018');
  assert.equal(parseCompactMcuHajiSampleId('1448181201801'), 'MCU-1448-1812-018');
  assert.equal(parseCompactMcuHajiSampleId('14481812018SERUM'), 'MCU-1448-1812-018');
  assert.equal(parseCompactMcuHajiSampleId('14482312005 EUIS 005'), 'MCU-1448-2312-005');
  assert.equal(parseCompactMcuHajiSampleId('1448-1812-018'), 'MCU-1448-1812-018');
  assert.equal(parseCompactMcuHajiSampleId('448-1812-018 ANTON PELITA NUGROHO'), 'MCU-1448-1812-018');
  assert.equal(parseCompactMcuHajiSampleId('261217000201'), null); // LIS Umum compact barcode must stay null!
  assert.equal(parseCompactMcuHajiSampleId('14489999018'), null); // invalid DDMM

  const posted: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      if (q.nomor_registrasi === 'MCU-1448-1812-018') {
        return res.end(
          JSON.stringify([
            { id: 'p-18', jemaah_id: 'j-18', nomor_registrasi: 'MCU-1448-1812-018', status: 'Sudah Terdaftar' },
          ])
        );
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j-18') {
      return res.end(JSON.stringify({ id: 'j-18', nama_jemaah: 'ANTON PELITA NUGROHO', jenis_kelamin: 'L' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([{ id: 'mt-chol', kode: 'KIM-004', name: 'Kolesterol Total', unit: 'mg/dL', category: 'Kimia Klinik' }])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      return res.end(
        JSON.stringify([
          { id: 'mi-chol', pendaftaran_id: 'p-18', test_id: 'mt-chol', kode: 'KIM-004', nama: 'Kolesterol Total', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      posted.push(body);
      return res.end(JSON.stringify({ id: 'tr-1', ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.end('[]');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const store = new BridgeStore(':memory:');
  try {
    const forwarder = new LisForwarder(
      {
        mode: 'dual',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
        apiKey: 'k',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: false,
      },
      store,
      { 'mindray-bs-chem': { TC: { lisCode: 'CHOL', channelNo: '6', name: 'Kolesterol Total' } } }
    );

    // 1. Bidirectional worklist lookup by compact barcode "14481812018"
    const order = await forwarder.lookupOrderForSample('14481812018', 'mindray-bs-chem');
    assert.ok(order);
    assert.equal(order.sampleId, '14481812018');
    assert.equal(order.patientId, 'MCU-1448-1812-018');
    assert.deepEqual(order.tests, ['6']);

    // 2. Result delivery by compact barcode "14481812018"
    store.saveLabResult(
      {
        instrumentId: 'mindray-bs-chem-1',
        instrumentName: 'Mindray BS-240',
        driver: 'mindray-bs-chem',
        protocol: 'HL7-MLLP',
        receivedAt: new Date().toISOString(),
        sampleId: '14481812018',
        isQc: false,
        comments: [],
        deviceMetadata: {},
        items: [{ rawCode: 'TC', lisCode: 'CHOL', name: 'Kolesterol Total', value: '185.0', unit: 'mg/dL', valueType: 'numeric', unmapped: false }],
      },
      false
    );
    await forwarder.flushOnce();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].registration_number, 'MCU-1448-1812-018');
    assert.equal(posted[0].patient_name, 'ANTON PELITA NUGROHO');
    assert.equal(posted[0].result_value, '185,0');
  } finally {
    store.close();
    server.close();
  }
});

test('Compact 12-digit MCU Haji 2 JPP barcode (trailing 2, e.g. 144823120052) locks delivery to KIM-002 (Glukosa 2 Jam PP) and returns only Glu-G in BS-240 worklist', async () => {
  assert.deepEqual(parseCompactMcuHajiBarcode('144823120052'), {
    nomorRegistrasi: 'MCU-1448-2312-005',
    glucosePhase: 'G2PP',
  });
  assert.deepEqual(parseCompactMcuHajiBarcode('14482312005-2PP'), {
    nomorRegistrasi: 'MCU-1448-2312-005',
    glucosePhase: 'G2PP',
  });
  assert.deepEqual(parseCompactMcuHajiBarcode('14482312005'), {
    nomorRegistrasi: 'MCU-1448-2312-005',
  });
  assert.deepEqual(parseCompactMcuHajiBarcode('1448181201801'), {
    nomorRegistrasi: 'MCU-1448-1812-018',
  });
  assert.equal(formatCompactMcuHajiBarcode('MCU-1448-2312-008', false), '14482312008');
  assert.equal(formatCompactMcuHajiBarcode('MCU-1448-2312-005', true), '144823120052');

  const posted: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      if (q.nomor_registrasi === 'MCU-1448-2312-005') {
        return res.end(
          JSON.stringify([
            { id: 'p-05', jemaah_id: 'j-05', nomor_registrasi: 'MCU-1448-2312-005', status: 'Sudah Terdaftar' },
          ])
        );
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j-05') {
      return res.end(JSON.stringify({ id: 'j-05', nama_jemaah: 'EUIS SADIAH', jenis_kelamin: 'P' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([
          { id: 'mt-gdp', kode: 'KIM-001', name: 'Glukosa Puasa', unit: 'mg/dL', category: 'Kimia Klinik' },
          { id: 'mt-2pp', kode: 'KIM-002', name: 'Glukosa 2 Jam PP', unit: 'mg/dL', category: 'Kimia Klinik' },
          { id: 'mt-chol', kode: 'KIM-004', name: 'Kolesterol Total', unit: 'mg/dL', category: 'Kimia Klinik' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      // ALL 3 still "Belum" -> 144823120052 MUST STILL pick ONLY KIM-002 (Glukosa 2 Jam PP) and NOT KIM-001 / KIM-004!
      return res.end(
        JSON.stringify([
          { id: 'mi-gdp', pendaftaran_id: 'p-05', test_id: 'mt-gdp', kode: 'KIM-001', nama: 'Glukosa Puasa', status: 'Belum' },
          { id: 'mi-2pp', pendaftaran_id: 'p-05', test_id: 'mt-2pp', kode: 'KIM-002', nama: 'Glukosa 2 Jam PP', status: 'Belum' },
          { id: 'mi-chol', pendaftaran_id: 'p-05', test_id: 'mt-chol', kode: 'KIM-004', nama: 'Kolesterol Total', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      posted.push(body);
      return res.end(JSON.stringify({ id: 'tr-1', ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.end('[]');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const store = new BridgeStore(':memory:');
  try {
    const forwarder = new LisForwarder(
      {
        mode: 'dual',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
        apiKey: 'k',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: false,
      },
      store,
      {
        'mindray-bs-chem': {
          'GLU-G': { lisCode: 'GDS', lisCodeAliases: ['GDP', 'G2PP'], channelNo: '1', name: 'Glukosa' },
          TC: { lisCode: 'CHOL', channelNo: '6', name: 'Kolesterol Total' },
        },
      }
    );

    // 1. BS-240 worklist query for 144823120052 -> ONLY returns Channel 1 (Glu-G), NOT Channel 6 (TC)!
    const order = await forwarder.lookupOrderForSample('144823120052', 'mindray-bs-chem');
    assert.ok(order);
    assert.equal(order.sampleId, '144823120052');
    assert.equal(order.patientId, 'MCU-1448-2312-005');
    assert.deepEqual(order.tests, ['1']);

    // 2. Result delivery for 144823120052 -> writes strictly to "Glukosa 2 Jam PP" (KIM-002), NEVER "Glukosa Puasa"!
    store.saveLabResult(
      {
        instrumentId: 'mindray-bs-chem-1',
        instrumentName: 'Mindray BS-240',
        driver: 'mindray-bs-chem',
        protocol: 'HL7-MLLP',
        receivedAt: new Date().toISOString(),
        sampleId: '144823120052',
        isQc: false,
        comments: [],
        deviceMetadata: {},
        items: [{ rawCode: 'Glu-G', lisCode: 'GDS', lisCodeAliases: ['GDP', 'G2PP'], name: 'Glukosa', value: '132.4', unit: 'mg/dL', valueType: 'numeric', unmapped: false }],
      },
      false
    );
    await forwarder.flushOnce();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].registration_number, 'MCU-1448-2312-005');
    assert.equal(posted[0].test_name, 'Glukosa 2 Jam PP');
    assert.equal(posted[0].result_value, '132,4');
  } finally {
    store.close();
    server.close();
  }
});

test('First-name 2JPP sample (EUIS 2JPP) prefers active prefix match (EUIS SADIAH) over old completed single-word exact match (EUIS)', async () => {
  const posted: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams.get('q') ? JSON.parse(url.searchParams.get('q')!) : {};
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji') {
      return res.end(
        JSON.stringify([
          { id: 'j-old', nama_jemaah: 'EUIS', jenis_kelamin: 'P' },
          { id: 'j-new', nama_jemaah: 'EUIS SADIAH', jenis_kelamin: 'P' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      if (q.jemaah_id === 'j-old') {
        return res.end(
          JSON.stringify([
            { id: 'p-old', jemaah_id: 'j-old', nomor_registrasi: 'MCU-1448-1612-005', tanggal_registrasi: '2026-12-16', status: 'Selesai' },
          ])
        );
      }
      if (q.jemaah_id === 'j-new') {
        return res.end(
          JSON.stringify([
            { id: 'p-new', jemaah_id: 'j-new', nomor_registrasi: 'MCU-1448-2312-005', tanggal_registrasi: '2026-12-23', status: 'Sudah Terdaftar' },
          ])
        );
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([{ id: 'mt-2pp', kode: 'KIM-002', name: 'Glukosa 2 Jam PP', unit: 'mg/dL', category: 'Kimia Klinik' }])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      if (q.pendaftaran_id === 'p-new') {
        return res.end(
          JSON.stringify([
            { id: 'mi-2pp', pendaftaran_id: 'p-new', test_id: 'mt-2pp', kode: 'KIM-002', nama: 'Glukosa 2 Jam PP', status: 'Belum' },
          ])
        );
      }
      return res.end('[]');
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      posted.push(body);
      return res.end(JSON.stringify({ id: 'tr-1', ...body }));
    }
    if (req.method === 'PUT') return res.end(JSON.stringify({ ok: true }));
    res.end('[]');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const adapter = new McuHajiAdapter();
    const fetchJson = async (u: string, init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }) => {
      const r = await fetch(u, {
        method: init.method,
        headers: { 'content-type': 'application/json' },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      });
      return { status: r.status, json: await r.json() };
    };
    const out = await adapter.deliverMessage(
      {
        mode: 'mcuhaji',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
        mcuHajiResultStatus: 'Draft',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        apiKey: 'k',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: false,
      },
      {
        instrumentId: 'mindray-bs-chem-1',
        instrumentName: 'Mindray BS-240',
        driver: 'mindray-bs-chem',
        protocol: 'HL7-MLLP',
        receivedAt: '2026-12-23T06:22:10.000Z',
        sampleId: 'EUIS 2JPP',
        isQc: false,
        comments: [],
        deviceMetadata: {},
        items: [
          { rawCode: 'Glu-G', lisCode: 'GDS', lisCodeAliases: ['GDP', 'G2PP'], name: 'Glukosa', value: '177.5', unit: 'mg/dL', valueType: 'numeric', unmapped: false },
        ],
      },
      fetchJson
    );
    assert.equal(out.nomorRegistrasi, 'MCU-1448-2312-005');
    assert.equal(posted.length, 1);
    assert.equal(posted[0].patient_name, 'EUIS SADIAH');
    assert.equal(posted[0].test_name, 'Glukosa 2 Jam PP');
    assert.equal(posted[0].result_value, '177,5');
  } finally {
    server.close();
  }
});
