import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { Hl7MllpEngine, wrapMllp } from '../src/engines/hl7-mllp.ts';
import { buildHematologyExcelBuffer } from '../src/lis/hematology-export.ts';
import {
  classifySampleForHematology,
  computeDiffCount100,
  parseAnalyzerValue,
  resolveSampleIdentity,
} from '../src/lis/hematology-rules.ts';
import { McuHajiAdapter } from '../src/lis/mcuhaji.ts';
import type { LisConfig, NormalizedLabMessage } from '../src/types.ts';

test('computeDiffCount100 guarantees integer total === 100 for sum === 100, sum < 100, and sum > 100', () => {
  // Case 1: sum === 100 (ASEP MULYANA 037 actual Sysmex data)
  const exact = computeDiffCount100({
    basofil: 0.9,
    eosinofil: 2.7,
    neutrofilSegmen: 53.2,
    limfosit: 36.0,
    monosit: 7.2,
  });
  assert.deepEqual(exact, {
    basofil: 1,
    eosinofil: 3,
    neutrofilBatang: 0,
    neutrofilSegmen: 53,
    limfosit: 36,
    monosit: 7,
    total: 100,
  });

  // Case 2: sum < 100 -> remainder goes to Neutrofil Batang
  const under = computeDiffCount100({
    basofil: 0.2,
    eosinofil: 1.2,
    neutrofilSegmen: 68.1,
    limfosit: 24.1,
    monosit: 6.1,
  });
  assert.deepEqual(under, {
    basofil: 0,
    eosinofil: 1,
    neutrofilBatang: 1,
    neutrofilSegmen: 68,
    limfosit: 24,
    monosit: 6,
    total: 100,
  });

  // Case 3: sum > 100 -> excess deducted from Neutrofil Segmen, Neutrofil Batang = 0
  const over = computeDiffCount100({
    basofil: 0.6, // 1
    eosinofil: 2.6, // 3
    neutrofilSegmen: 53.6, // 54 -> 52
    limfosit: 35.6, // 36
    monosit: 7.6, // 8 (sum=102 -> excess=2)
  });
  assert.deepEqual(over, {
    basofil: 1,
    eosinofil: 3,
    neutrofilBatang: 0,
    neutrofilSegmen: 52,
    limfosit: 36,
    monosit: 8,
    total: 100,
  });
});

test('Hematology parser strips analyzer flag prefixes and handles *****/+++++ as invalid', () => {
  assert.deepEqual(parseAnalyzerValue('RH 16.6 '), {
    numeric: 16.6,
    displayText: '16.6',
    invalidMarker: null,
    extractedFlag: 'RH',
  });
  assert.deepEqual(parseAnalyzerValue('RL 36.6 '), {
    numeric: 36.6,
    displayText: '36.6',
    invalidMarker: null,
    extractedFlag: 'RL',
  });
  assert.deepEqual(parseAnalyzerValue('R 4.34 '), {
    numeric: 4.34,
    displayText: '4.34',
    invalidMarker: null,
    extractedFlag: 'R',
  });
  assert.deepEqual(parseAnalyzerValue('L 10.5 '), {
    numeric: 10.5,
    displayText: '10.5',
    invalidMarker: null,
    extractedFlag: 'L',
  });
  assert.equal(parseAnalyzerValue(' ***** ').numeric, null);
  assert.equal(parseAnalyzerValue(' ***** ').invalidMarker, '*****');
  assert.equal(parseAnalyzerValue('+++++').numeric, null);
  assert.equal(parseAnalyzerValue('+++++').invalidMarker, '+++++');
});

test('Hematology sample classifier separates Background, QC/Control/CAL, and suspicious qch', () => {
  assert.deepEqual(classifySampleForHematology('Background', ''), {
    skip: true,
    kind: 'background',
    reason: 'Background',
  });
  assert.equal(classifySampleForHematology('QC-6123', '').skip, true);
  assert.equal(classifySampleForHematology('12', 'Control Normal').skip, true);
  assert.equal(classifySampleForHematology('CAL-01', '').skip, true);
  const qch = classifySampleForHematology('5', 'qch');
  assert.equal(qch.skip, false);
  if (!qch.skip) {
    assert.equal(qch.suspiciousQc, true);
  }
});

test('Sample identity resolution handles text-only Sample ID, numeric-only Sample ID, and Name+Seq', () => {
  assert.deepEqual(resolveSampleIdentity('SITI AMINAH', ''), { noSampel: '', nama: 'SITI AMINAH' });
  assert.deepEqual(resolveSampleIdentity('12', ''), { noSampel: '12', nama: '' });
  assert.deepEqual(resolveSampleIdentity('ASEP MULYANA 037', ''), { noSampel: '037', nama: 'ASEP MULYANA' });
  assert.deepEqual(resolveSampleIdentity('7', '  BUDI  SANTOSO  '), { noSampel: '7', nama: 'BUDI SANTOSO' });
});

test('Excel (.xlsx) exporter builds Hasil_LIS (5 core + 6 diff 100% for Sysmex, empty diff for 3-part) and Dilewati', async () => {
  const mkSysmex = (
    sampleId: string,
    patientName: string | undefined,
    completedAt: string,
    vals: {
      hgb?: string; wbc?: string; plt?: string; rbc?: string; hct?: string;
      baso?: string; eo?: string; neut?: string; lymph?: string; mono?: string;
    }
  ): NormalizedLabMessage => ({
    instrumentId: 'sysmex-xn330-1',
    instrumentName: 'Sysmex XN-330',
    driver: 'sysmex-xn330',
    protocol: 'ASTM',
    receivedAt: '2026-12-10T07:00:00.000Z',
    sampleId,
    patientName,
    isQc: false,
    comments: [],
    deviceMetadata: {},
    items: [
      ...(vals.hgb !== undefined ? [{ rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: vals.hgb, unit: 'g/dL', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.wbc !== undefined ? [{ rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: vals.wbc, unit: '10*3/uL', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.plt !== undefined ? [{ rawCode: 'PLT', lisCode: 'TROM', name: 'Trombosit', value: vals.plt, unit: '10*3/uL', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.rbc !== undefined ? [{ rawCode: 'RBC', lisCode: 'ERI', name: 'Eritrosit', value: vals.rbc, unit: '10*6/uL', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.hct !== undefined ? [{ rawCode: 'HCT', lisCode: 'HT', name: 'Hematokrit', value: vals.hct, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.baso !== undefined ? [{ rawCode: 'BASO%', lisCode: 'DIFF-BAS', name: 'Basofil', value: vals.baso, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.eo !== undefined ? [{ rawCode: 'EO%', lisCode: 'DIFF-EOS', name: 'Eosinofil', value: vals.eo, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.neut !== undefined ? [{ rawCode: 'NEUT%', lisCode: 'DIFF-NEU', name: 'Neutrofil Segmen', value: vals.neut, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.lymph !== undefined ? [{ rawCode: 'LYMPH%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: vals.lymph, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
      ...(vals.mono !== undefined ? [{ rawCode: 'MONO%', lisCode: 'DIFF-MON', name: 'Monosit', value: vals.mono, unit: '%', valueType: 'numeric' as const, completedAt, unmapped: false }] : []),
    ],
  });

  const messages: NormalizedLabMessage[] = [
    mkSysmex('2', 'qch', '20261210101500', {
      hgb: '+++++', wbc: 'RH 16.6 ', plt: '250', rbc: 'R 4.34 ', hct: 'RL 36.6 ',
      baso: '0.2', eo: '1.2', neut: '68.1', lymph: '24.1', mono: '6.1',
    }),
    mkSysmex('Background', undefined, '20261210080500', { hgb: '0.0', wbc: '0.01', plt: '0', rbc: '0.0', hct: '0.0' }),
    mkSysmex('BACKGROUND', undefined, '20261210080100', { hgb: '0.0', wbc: '0.00', plt: '0', rbc: '0.0', hct: '0.0' }),
    mkSysmex('QC-100', undefined, '20261210081000', { hgb: '13.5', wbc: '7.0', plt: '250', rbc: '4.5', hct: '40.0' }),
    mkSysmex('ASEP MULYANA 037', undefined, '20261209125138', {
      hgb: '13.7', wbc: '5.28', plt: '291', rbc: '5.54', hct: '41.5',
      baso: '0.9', eo: '2.7', neut: '53.2', lymph: '36.0', mono: '7.2',
    }),
  ];

  const { buffer, summary } = await buildHematologyExcelBuffer(messages);
  assert.equal(summary.processedCount, 2);
  assert.equal(summary.skippedBackgroundCount, 2);
  assert.equal(summary.skippedNonBackgroundCount, 1);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);

  const ws = wb.getWorksheet('Hasil_LIS');
  assert.ok(ws);
  const headers = Array.from({ length: 16 }, (_, i) => ws.getRow(1).getCell(i + 1).value);
  assert.deepEqual(headers, [
    'Tanggal',
    'Jam',
    'No. Sampel',
    'Nama',
    'Hemoglobin (g/dL)',
    'Hitung Jumlah Leukosit (/µL)',
    'Hitung Jumlah Trombosit (/µL)',
    'Hitung Jumlah Eritrosit (juta/µL)',
    'Hematokrit (%)',
    'Basofil (%)',
    'Eosinofil (%)',
    'Neutrofil Batang (%)',
    'Neutrofil Segmen (%)',
    'Limfosit (%)',
    'Monosit (%)',
    'Catatan',
  ]);

  // Row 2 = ASEP MULYANA 037 (diff sum = 1+3+0+53+36+7 = 100)
  const r2 = ws.getRow(2);
  assert.equal(r2.getCell(5).value, 13.7);
  assert.equal(r2.getCell(6).value, 5280);
  assert.equal(r2.getCell(7).value, 291000);
  assert.equal(r2.getCell(8).value, 5.54);
  assert.equal(r2.getCell(9).value, 41.5);
  assert.deepEqual(
    [10, 11, 12, 13, 14, 15].map((c) => r2.getCell(c).value),
    [1, 3, 0, 53, 36, 7]
  );

  // Row 3 = qch (diff sum < 100 -> Neutrofil Batang gets 1 -> 0+1+1+68+24+6 = 100)
  const r3 = ws.getRow(3);
  assert.equal(r3.getCell(5).value, null);
  assert.equal((r3.getCell(5).fill as ExcelJS.FillPattern)?.fgColor?.argb, 'FFFFF2CC');
  assert.equal(r3.getCell(6).value, 16600);
  assert.deepEqual(
    [10, 11, 12, 13, 14, 15].map((c) => r3.getCell(c).value),
    [0, 1, 1, 68, 24, 6]
  );
  assert.match(String(r3.getCell(16).value), /dicurigai QC, cek manual/);
  assert.match(String(r3.getCell(16).value), /HGB tidak valid dari alat \(\+\+\+\+\+\), cek manual/);

  // Sheet 2: Dilewati
  const wsSkip = wb.getWorksheet('Dilewati');
  assert.ok(wsSkip);
  assert.equal(wsSkip.rowCount, 3);
  assert.match(String(wsSkip.getRow(2).getCell(5).value), /2 baris/);
  assert.equal(wsSkip.getRow(3).getCell(3).value, 'QC-100');
});

test('MCU Haji adapter sends 100%-normalized 6-part diff count (including HEM-008 Batang) for Sysmex XN-330, and 5-core only for 3-part Mindray', async () => {
  const created: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/Sample') return res.end('[]');
    if (req.method === 'GET' && url.pathname === '/api/entities/PendaftaranMCU') {
      return res.end(JSON.stringify([{ id: 'p1', jemaah_id: 'j1', nomor_registrasi: 'MCU-1448-1012-001' }]));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/JemaahHaji/j1') {
      return res.end(JSON.stringify({ id: 'j1', nama_jemaah: 'BUDI', jenis_kelamin: 'L' }));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MasterTest') {
      return res.end(
        JSON.stringify([
          { id: 'mt1', kode: 'HEM-001', name: 'Hemoglobin', unit: 'g/dL', category: 'Hematologi' },
          { id: 'mt2', kode: 'HEM-002', name: 'Hitung Jumlah Leukosit', unit: '/µL', category: 'Hematologi' },
          { id: 'mt6', kode: 'HEM-006', name: 'Basofil', unit: '%', normal_range: '0', category: 'Hematologi' },
          { id: 'mt7', kode: 'HEM-007', name: 'Eosinofil', unit: '%', normal_range: '1 – 6', category: 'Hematologi' },
          { id: 'mt8', kode: 'HEM-008', name: 'Neutrofil Batang', unit: '%', normal_range: '3 – 6', category: 'Hematologi' },
          { id: 'mt9', kode: 'HEM-009', name: 'Neutrofil Segmen', unit: '%', normal_range: '40 – 70', category: 'Hematologi' },
          { id: 'mt10', kode: 'HEM-010', name: 'Limfosit', unit: '%', normal_range: '20 – 45', category: 'Hematologi' },
          { id: 'mt11', kode: 'HEM-011', name: 'Monosit', unit: '%', normal_range: '2 – 10', category: 'Hematologi' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/MCUPemeriksaanItem') {
      return res.end(
        JSON.stringify([
          { id: 'i1', pendaftaran_id: 'p1', test_id: 'mt1', kode: 'HEM-001', nama: 'Hemoglobin', status: 'Belum' },
          { id: 'i2', pendaftaran_id: 'p1', test_id: 'mt2', kode: 'HEM-002', nama: 'Hitung Jumlah Leukosit', status: 'Belum' },
          { id: 'i6', pendaftaran_id: 'p1', test_id: 'mt6', kode: 'HEM-006', nama: 'Basofil', status: 'Belum' },
          { id: 'i7', pendaftaran_id: 'p1', test_id: 'mt7', kode: 'HEM-007', nama: 'Eosinofil', status: 'Belum' },
          { id: 'i8', pendaftaran_id: 'p1', test_id: 'mt8', kode: 'HEM-008', nama: 'Neutrofil Batang', status: 'Belum' },
          { id: 'i9', pendaftaran_id: 'p1', test_id: 'mt9', kode: 'HEM-009', nama: 'Neutrofil Segmen', status: 'Belum' },
          { id: 'i10', pendaftaran_id: 'p1', test_id: 'mt10', kode: 'HEM-010', nama: 'Limfosit', status: 'Belum' },
          { id: 'i11', pendaftaran_id: 'p1', test_id: 'mt11', kode: 'HEM-011', nama: 'Monosit', status: 'Belum' },
        ])
      );
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/TestResult') return res.end('[]');
    if (req.method === 'POST' && url.pathname === '/api/entities/TestResult') {
      created.push(body);
      return res.end(JSON.stringify({ id: 'tr-' + created.length, ...body }));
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

    // 1. Sysmex XN-330: HGB invalid (+++++), WBC valid, 5 diff params sum to 99 -> Batang=1 -> 1 + 6 = 7 written
    const sysmexMsg: NormalizedLabMessage = {
      instrumentId: 'sysmex-xn330-1',
      instrumentName: 'Sysmex XN-330',
      driver: 'sysmex-xn330',
      protocol: 'ASTM',
      receivedAt: new Date().toISOString(),
      sampleId: 'MCU-1448-1012-001',
      isQc: false,
      comments: [],
      deviceMetadata: {},
      items: [
        { rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '+++++', unit: 'g/dL', valueType: 'numeric', unmapped: false },
        { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '7500', unit: '/mm3', valueType: 'numeric', unmapped: false },
        { rawCode: 'BASO%', lisCode: 'DIFF-BAS', name: 'Basofil', value: '0.2', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'EO%', lisCode: 'DIFF-EOS', name: 'Eosinofil', value: '1.2', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'NEUT%', lisCode: 'DIFF-NEU', name: 'Neutrofil Segmen', value: '68.1', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'LYMPH%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '24.1', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'MONO%', lisCode: 'DIFF-MON', name: 'Monosit', value: '6.1', unit: '%', valueType: 'numeric', unmapped: false },
      ],
    };
    const out1 = await adapter.deliverMessage(cfg, sysmexMsg, fetchJson);
    assert.equal(out1.writtenCount, 7);
    const byName = new Map(created.map((r) => [r.test_name, r.result_value]));
    assert.equal(byName.get('Hitung Jumlah Leukosit'), '7.500');
    assert.equal(byName.get('Basofil'), '0');
    assert.equal(byName.get('Eosinofil'), '1');
    assert.equal(byName.get('Neutrofil Batang'), '1');
    assert.equal(byName.get('Neutrofil Segmen'), '68');
    assert.equal(byName.get('Limfosit'), '24');
    assert.equal(byName.get('Monosit'), '6');

    // 2. Mindray BC-5150 (5-part): sends 5 diff percentages (BAS%, EOS%, NEU%, LYM%, MON%) -> normalized 6-part 100% written!
    created.length = 0;
    const bc5150Msg: NormalizedLabMessage = {
      ...sysmexMsg,
      instrumentId: 'mindray-bc5150-1',
      instrumentName: 'Mindray BC-5150',
      driver: 'mindray-bc20s-30s',
      items: [
        { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '7500', unit: '/mm3', valueType: 'numeric', unmapped: false },
        { rawCode: 'BAS%', lisCode: 'DIFF-BAS', name: 'Basofil', value: '0.2', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'EOS%', lisCode: 'DIFF-EOS', name: 'Eosinofil', value: '1.2', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'NEU%', lisCode: 'DIFF-NEU', name: 'Neutrofil Segmen', value: '68.1', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'LYM%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '24.1', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'MON%', lisCode: 'DIFF-MON', name: 'Monosit', value: '6.1', unit: '%', valueType: 'numeric', unmapped: false },
      ],
    };
    const out5150 = await adapter.deliverMessage(cfg, bc5150Msg, fetchJson);
    assert.equal(out5150.writtenCount, 7);

    // 3. Mindray BC-20s/30s (3-part: only LYM%, MID%, GRAN%): diff count excluded -> ONLY WBC written
    created.length = 0;
    const mindray3PartMsg: NormalizedLabMessage = {
      ...sysmexMsg,
      instrumentId: 'mindray-bc20s-30s-1',
      instrumentName: 'Mindray BC-20s',
      driver: 'mindray-bc20s-30s',
      items: [
        { rawCode: 'WBC', lisCode: 'LEU', name: 'Leukosit', value: '7500', unit: '/mm3', valueType: 'numeric', unmapped: false },
        { rawCode: 'LYM%', lisCode: 'DIFF-LIM', name: 'Limfosit', value: '30.0', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'MID%', lisCode: 'MID%', name: 'Mid Cells %', value: '8.0', unit: '%', valueType: 'numeric', unmapped: false },
        { rawCode: 'GRAN%', lisCode: 'GRAN%', name: 'Granulosit %', value: '62.0', unit: '%', valueType: 'numeric', unmapped: false },
      ],
    };
    const out2 = await adapter.deliverMessage(cfg, mindray3PartMsg, fetchJson);
    assert.equal(out2.writtenCount, 1);
    assert.equal(created[0].test_name, 'Hitung Jumlah Leukosit');
  } finally {
    server.close();
  }
});

test('Hl7MllpEngine tcp-client connects to Mindray BC-5150 server, receives ORU^R01, and replies ACK^R01', async () => {
  let ackReceived = '';
  let receivedCtrlId = '';
  const sampleOru = [
    'MSH|^~\\&|BC-5150|Mindray|||20261211135000||ORU^R01|MSG5150|P|2.3.1||||||UNICODE',
    'PID|1||||TEST PASIEN',
    'OBR|1||TEST PASIEN 001|00001^Automated Count^99MRC|||20261211135000',
    'OBX|1|NM|718-7^HGB^LN||140|g/L|120-160|N|||F',
  ].join('\r') + '\r';

  const mockAnalyzer = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      ackReceived += chunk.toString('utf8');
    });
    socket.write(wrapMllp(sampleOru));
  });

  await new Promise<void>((r) => mockAnalyzer.listen(0, '127.0.0.1', () => r()));
  const port = (mockAnalyzer.address() as net.AddressInfo).port;

  let resolveMsg!: () => void;
  const msgDone = new Promise<void>((r) => { resolveMsg = r; });

  const engine = new Hl7MllpEngine({
    instrumentId: 'mindray-bc5150-test',
    mode: 'tcp-client',
    host: '127.0.0.1',
    port,
    reconnectIntervalMs: 1000,
    onMessage: (hl7) => {
      receivedCtrlId = hl7.messageControlId;
      resolveMsg();
    },
  });

  try {
    await engine.start();
    await msgDone;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(receivedCtrlId, 'MSG5150');
    assert.match(ackReceived, /MSA\|AA\|MSG5150/);
  } finally {
    await engine.stop();
    await new Promise<void>((r) => mockAnalyzer.close(() => r()));
  }
});
