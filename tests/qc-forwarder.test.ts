import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { BridgeStore } from '../src/db/store.ts';
import { parseMindrayBc20s30sMessage } from '../src/drivers/mindray-bc20s-30s.ts';
import { parseMindrayBsChemHl7Message } from '../src/drivers/mindray-bs-chem.ts';
import { parseHl7Message } from '../src/engines/hl7-mllp.ts';
import { LisForwarder } from '../src/lis/forwarder.ts';
import {
  type GeneralLisQcMaterial,
  type GeneralLisQcRun,
  evaluateWestgard,
  matchQcMaterial,
  matchQcMaterialDetailed,
  normalizeLot,
  normalizeQcLevel,
} from '../src/lis/qc-forwarder.ts';
import type { LisConfig, NormalizedLabMessage } from '../src/types.ts';

test('normalizeQcLevel maps Mindray L/M/H, Sysmex QC-...01/02/03, and Level 1/2/3 cleanly', () => {
  assert.equal(normalizeQcLevel('L'), '1');
  assert.equal(normalizeQcLevel('M'), '2');
  assert.equal(normalizeQcLevel('H'), '3');
  assert.equal(normalizeQcLevel(undefined, 'QC-61041101'), '1');
  assert.equal(normalizeQcLevel(undefined, 'QC-61041102'), '2');
  assert.equal(normalizeQcLevel(undefined, 'QC-61041103'), '3');
  assert.equal(normalizeQcLevel(undefined, 'BC5D2601L'), '1');
  assert.equal(normalizeQcLevel(undefined, 'BC5D2601N'), '2');
  assert.equal(normalizeQcLevel(undefined, 'BC5D2601H'), '3');
  assert.equal(normalizeQcLevel(undefined, 'Control Normal'), '2');
});

test('evaluateWestgard computes Z-score and 1-2s, 1-3s, 2-2s, R-4s identically to lis.labkespurwakarta.com', () => {
  const matL1: GeneralLisQcMaterial = {
    id: 'qm-hb-1',
    nama_bahan: 'Mindray BC-5D Low',
    level: '1',
    lot: 'BC5D2601',
    test_kode: 'HB',
    alat: 'Mindray BC-5150',
    mean_target: 6.0,
    sd_target: 0.4,
    status_lot: 'baseline',
  };
  const matL3: GeneralLisQcMaterial = {
    ...matL1,
    id: 'qm-hb-3',
    nama_bahan: 'Mindray BC-5D High',
    level: '3',
    mean_target: 17.0,
    sd_target: 0.5,
  };

  // Normal (+0.5 SD)
  const rOk = evaluateWestgard(6.2, matL1);
  assert.equal(rOk.zscore, 0.5);
  assert.deepEqual(rOk.aturan_dilanggar, []);
  assert.equal(rOk.status, 'diterima');

  // 1-2s warning (+2.5 SD)
  const rWarn = evaluateWestgard(7.0, matL1);
  assert.equal(rWarn.zscore, 2.5);
  assert.deepEqual(rWarn.aturan_dilanggar, ['1-2s']);
  assert.equal(rWarn.status, 'peringatan');

  // 1-3s rejection (+3.25 SD)
  const r13s = evaluateWestgard(7.3, matL1);
  assert.equal(r13s.zscore, 3.25);
  assert.deepEqual(r13s.aturan_dilanggar, ['1-3s']);
  assert.equal(r13s.status, 'ditolak');

  // Cross-day 2-2s rejection (previous run +2.2 SD, current +2.5 SD)
  const prevRun: GeneralLisQcRun = {
    qc_material_id: 'qm-hb-1',
    test_kode: 'HB',
    nilai: 6.88,
    waktu: '2026-12-15T01:00:00Z',
    tanggal: '2026-12-15',
    zscore: 2.2,
    status: 'peringatan',
  };
  const r22s = evaluateWestgard(7.0, matL1, prevRun);
  assert.deepEqual(r22s.aturan_dilanggar, ['1-2s', '2-2s']);
  assert.equal(r22s.status, 'ditolak');

  // Same-day cross-level R-4s rejection (Level 1 = +2.5 SD, Level 3 = -2.0 SD -> diff = 4.5 SD > 4)
  const level1Today: GeneralLisQcRun = {
    qc_material_id: 'qm-hb-1',
    test_kode: 'HB',
    alat: 'Mindray BC-5150',
    level: '1',
    nilai: 7.0,
    waktu: '2026-12-16T01:00:00Z',
    tanggal: '2026-12-16',
    zscore: 2.5,
    status: 'peringatan',
  };
  const r4s = evaluateWestgard(16.0, matL3, null, [level1Today]); // z = -2.0, |2.5 - (-2.0)| = 4.5 > 4
  assert.ok(r4s.aturan_dilanggar.includes('R-4s'));
  assert.equal(r4s.status, 'ditolak');
});

test('Auto-QC forwards 3-level Mindray BC-5150 HL7 QC to LIS Umum QcRun (and skips Background & MCU Haji)', async () => {
  const createdQcRuns: GeneralLisQcRun[] = [];
  let mcuCalls = 0;

  const materials: GeneralLisQcMaterial[] = [
    { id: 'qm-hb-1', nama_bahan: 'BC-5D Low', level: '1', lot: 'BC5D2601', test_kode: 'HB', alat: 'Mindray BC-5150', mean_target: 6.0, sd_target: 0.4, status_lot: 'baseline' },
    { id: 'qm-hb-2', nama_bahan: 'BC-5D Normal', level: '2', lot: 'BC5D2601', test_kode: 'HB', alat: 'Mindray BC-5150', mean_target: 12.5, sd_target: 0.5, status_lot: 'baseline' },
    { id: 'qm-hb-3', nama_bahan: 'BC-5D High', level: '3', lot: 'BC5D2601', test_kode: 'HB', alat: 'Mindray BC-5150', mean_target: 17.0, sd_target: 0.5, status_lot: 'baseline' },
    { id: 'qm-leu-1', nama_bahan: 'BC-5D Low', level: '1', lot: 'BC5D2601', test_kode: 'LEU', alat: 'Mindray BC-5150', mean_target: 3200, sd_target: 300, status_lot: 'baseline' },
  ];

  const genServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    res.setHeader('content-type', 'application/json');

    if (req.method === 'GET' && url.pathname === '/api/entities/QcMaterial') {
      return res.end(JSON.stringify(materials));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/QcRun') {
      const qRaw = url.searchParams.get('q');
      const q = qRaw ? JSON.parse(qRaw) : {};
      let list = [...createdQcRuns];
      if (q.qc_material_id) list = list.filter((r) => r.qc_material_id === q.qc_material_id);
      if (q.tanggal) list = list.filter((r) => r.tanggal === q.tanggal);
      return res.end(JSON.stringify(list));
    }
    if (req.method === 'POST' && url.pathname === '/api/entities/QcRun') {
      const saved = { id: `qr-${createdQcRuns.length + 1}`, ...body };
      createdQcRuns.push(saved);
      return res.end(JSON.stringify(saved));
    }
    res.statusCode = 404;
    res.end('{}');
  });

  const mcuServer = http.createServer((_req, res) => {
    mcuCalls += 1;
    res.statusCode = 500;
    res.end('{}');
  });

  await new Promise<void>((r) => genServer.listen(0, '127.0.0.1', () => r()));
  await new Promise<void>((r) => mcuServer.listen(0, '127.0.0.1', () => r()));
  const genPort = (genServer.address() as { port: number }).port;
  const mcuPort = (mcuServer.address() as { port: number }).port;

  try {
    const store = new BridgeStore(':memory:');
    const cfg: LisConfig = {
      mode: 'dual',
      base44ApiBaseUrl: `http://127.0.0.1:${mcuPort}/api/entities`,
      generalLis: {
        apiBaseUrl: `http://127.0.0.1:${genPort}/api/entities`,
        apiKey: 'gen-key',
        bridgeOperatorEmail: 'bridge@labkespurwakarta.com',
      },
      resultEndpointUrl: '',
      orderQueryEndpointUrl: '',
      apiKey: 'mcu-key',
      timeoutMs: 5000,
      retryIntervalMs: 5000,
      maxRetries: 2,
      forwardQcResults: true,
    };
    const forwarder = new LisForwarder(cfg, store, {});
    const inst = {
      id: 'mindray-bc5150-1',
      name: 'Mindray BC-5150',
      driver: 'mindray-bc20s-30s' as const,
      enabled: true,
      transport: 'tcp-client' as const,
      host: '192.168.10.30',
      port: 5100,
    };
    const mappings = {
      'mindray-bc20s-30s': {
        WBC: { lisCode: 'LEU', name: 'Leukosit', multiplier: 1000, applyMultiplierIfUnitMatches: ['10*9', '10*3'], targetUnit: '/mm3', decimals: 0 },
        HGB: { lisCode: 'HB', name: 'Hemoglobin', targetUnit: 'g/dL' },
      },
    };

    const sendQcLevel = async (levelCode: 'L' | 'M' | 'H', hgb: string, wbc: string) => {
      const hl7 = parseHl7Message(
        [
          'MSH|^~\\&|||||20261216080000||ORU^R01|10|Q|2.3.1||||||UNICODE',
          'OBR|1|BC5D2601|BC5D2601|00003^LJ QCR^99MRC|||20261216080000',
          `OBX|1|IS|05001^Qc Level^99MRC||${levelCode}||||||F`,
          `OBX|2|NM|718-7^HGB^LN||${hgb}|g/dL||N|||F`,
          `OBX|3|NM|6690-2^WBC^LN||${wbc}|10*3/uL||N|||F`,
        ].join('\r')
      );
      const parsed = parseMindrayBc20s30sMessage(hl7, inst, mappings);
      assert.equal(parsed.kind, 'result');
      assert.equal(parsed.result?.isQc, true);
      store.saveLabResult(parsed.result!, true);
      await forwarder.flushOnce();
    };

    // Morning 3-level QC: Low (+2.5 SD warning), Normal (0.0 SD ok), High (-2.0 SD -> triggers R-4s with Low!)
    await sendQcLevel('L', '7.0', '3.30');
    await sendQcLevel('M', '12.5', '7.10');
    await sendQcLevel('H', '16.0', '16.20');

    // Background sample must be skipped completely
    const bgMsg: NormalizedLabMessage = {
      instrumentId: inst.id,
      instrumentName: inst.name,
      driver: 'mindray-bc20s-30s',
      protocol: 'HL7-MLLP',
      receivedAt: new Date().toISOString(),
      sampleId: 'Background',
      isQc: true,
      items: [{ rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '0.0', valueType: 'numeric', unmapped: false }],
      comments: [],
      deviceMetadata: {},
    };
    await forwarder.enqueueAndTrySend(bgMsg);

    assert.equal(mcuCalls, 0, 'QC must never call MCU Haji API');
    assert.equal(createdQcRuns.length, 4, '3 levels of HB + 1 level of LEU written to QcRun');

    const hbL1 = createdQcRuns.find((r) => r.qc_material_id === 'qm-hb-1')!;
    const hbL2 = createdQcRuns.find((r) => r.qc_material_id === 'qm-hb-2')!;
    const hbL3 = createdQcRuns.find((r) => r.qc_material_id === 'qm-hb-3')!;
    const leuL1 = createdQcRuns.find((r) => r.qc_material_id === 'qm-leu-1')!;

    assert.equal(hbL1.level, '1');
    assert.equal(hbL1.status, 'peringatan');
    assert.deepEqual(hbL1.aturan_dilanggar, ['1-2s']);
    assert.equal(hbL2.level, '2');
    assert.equal(hbL2.status, 'diterima');
    assert.equal(hbL3.level, '3');
    assert.equal(hbL3.status, 'ditolak');
    assert.ok(hbL3.aturan_dilanggar?.includes('R-4s'), 'Level 3 cross-level R-4s against Level 1 detected!');
    assert.equal(leuL1.nilai, 3300);
    assert.equal(leuL1.status, 'diterima');

    // Check matchQcMaterial rejects wrong analyzer explicitly
    const sysmexMsg: NormalizedLabMessage = {
      ...bgMsg,
      instrumentId: 'sysmex-xn330-1',
      instrumentName: 'Sysmex XN-330',
      sampleId: 'QC-61041101',
    };
    assert.equal(
      matchQcMaterial(materials, bgMsg.items[0], sysmexMsg, '1', '61041101'),
      null,
      'Must not match Mindray BC-5150 material to Sysmex XN-330 QC'
    );
  } finally {
    await new Promise<void>((r) => genServer.close(() => r()));
    await new Promise<void>((r) => mcuServer.close(() => r()));
  }
});

test('Auto-QC splits Mindray BS-240 2-level CCM Lv1/Lv2 packed OBR into Level 1 and Level 2 QcRun entries', async () => {
  assert.equal(normalizeQcLevel('CCM Lv1'), '1');
  assert.equal(normalizeQcLevel('CCM Lv2'), '2');

  const materials: GeneralLisQcMaterial[] = [
    {
      id: 'qm-au-1',
      nama_bahan: 'CCM Lv1',
      level: '1',
      lot: '059326005',
      test_kode: 'AU',
      alat: 'Mindray BS-240',
      mean_target: 4.5,
      sd_target: 0.3,
      status_lot: 'baseline',
    },
    {
      id: 'qm-au-2',
      nama_bahan: 'CCM Lv2',
      level: '2',
      lot: '059426007',
      test_kode: 'AU',
      alat: 'Mindray BS-240',
      mean_target: 8.8,
      sd_target: 0.5,
      status_lot: 'baseline',
    },
  ];
  const createdQcRuns: GeneralLisQcRun[] = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/QcMaterial') {
      return res.end(JSON.stringify(materials));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/QcRun') {
      return res.end(JSON.stringify(createdQcRuns));
    }
    if (req.method === 'POST' && url.pathname === '/api/entities/QcRun') {
      const row = { ...(body as unknown as GeneralLisQcRun), id: `qr-${createdQcRuns.length + 1}` };
      createdQcRuns.push(row);
      return res.end(JSON.stringify(row));
    }
    res.end('[]');
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const store = new BridgeStore(':memory:');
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
        forwardQcResults: true,
      },
      store
    );

    const bsInst = {
      id: 'mindray-bs-chem-1',
      name: 'Mindray BS-240',
      driver: 'mindray-bs-chem' as const,
      enabled: true,
      transport: 'tcp-server' as const,
      host: '0.0.0.0',
      port: 5250,
    };
    const rawQc = [
      'MSH|^~\\&|||||20261216080500||ORU^R01|1|P|2.3.1||||2||ASCII|||',
      'OBR|1|9|UA|^|||20261216080000||||2|1^2|CCM Lv1^CCM Lv2|059326005^059426007|20270601^20270601||L^H|4.500000^8.800000|0.300000^0.500000|4.450000^8.900000||||||||||||||||||||||||||||',
    ].join('\r');
    const parsed = parseMindrayBsChemHl7Message(parseHl7Message(rawQc), bsInst, {
      'mindray-bs-chem': { UA: { lisCode: 'AU', channelNo: '9', name: 'Asam Urat', targetUnit: 'mg/dL', decimals: 2 } },
    });
    assert.equal(parsed.kind, 'result');
    assert.equal(parsed.results?.length, 2);

    for (const msg of parsed.results!) {
      store.saveLabResult(msg, true);
    }
    await forwarder.flushOnce();

    assert.equal(createdQcRuns.length, 2);
    assert.equal(createdQcRuns[0].qc_material_id, 'qm-au-1');
    assert.equal(createdQcRuns[0].level, '1');
    assert.equal(createdQcRuns[0].nilai, 4.45);
    assert.equal(createdQcRuns[0].status, 'diterima');
    assert.equal(createdQcRuns[1].qc_material_id, 'qm-au-2');
    assert.equal(createdQcRuns[1].level, '2');
    assert.equal(createdQcRuns[1].nilai, 8.9);
    assert.equal(createdQcRuns[1].status, 'diterima');
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});

const BS_INST = {
  id: 'mindray-bs-chem-1',
  name: 'Mindray BS-240',
  driver: 'mindray-bs-chem' as const,
  enabled: true,
  transport: 'tcp-server' as const,
  host: '0.0.0.0',
  port: 5250,
};
const BS_RAW_QC_UA = [
  'MSH|^~\\&|||||20261217090400||ORU^R01|1|P|2.3.1||||2||ASCII|||',
  'OBR|1|9|UA|^|||20261217090000||||2|1^2|CCM Lv1^CCM Lv2|059326005^059426007|20270601^20270601||L^H|5.200000^10.100000|0.400000^0.700000|5.400000^10.500000||||||||||||||||||||||||||||',
].join('\r');
const BS_MAP = {
  'mindray-bs-chem': { UA: { lisCode: 'AU', channelNo: '9', name: 'Asam Urat', targetUnit: 'mg/dL', decimals: 2 } },
};

async function runBsQcAgainst(
  materials: GeneralLisQcMaterial[],
  extraCfg: Partial<LisConfig> = {}
): Promise<{ runs: GeneralLisQcRun[]; createdMaterials: GeneralLisQcMaterial[]; errors: string[] }> {
  const runs: GeneralLisQcRun[] = [];
  const createdMaterials: GeneralLisQcMaterial[] = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/QcMaterial') {
      return res.end(JSON.stringify([...materials, ...createdMaterials]));
    }
    if (req.method === 'POST' && url.pathname === '/api/entities/QcMaterial') {
      const row = { ...(body as unknown as GeneralLisQcMaterial), id: `qm-new-${createdMaterials.length + 1}` };
      createdMaterials.push(row);
      return res.end(JSON.stringify(row));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/QcRun') {
      return res.end(JSON.stringify(runs));
    }
    if (req.method === 'POST' && url.pathname === '/api/entities/QcRun') {
      const row = { ...(body as unknown as GeneralLisQcRun), id: `qr-${runs.length + 1}` };
      runs.push(row);
      return res.end(JSON.stringify(row));
    }
    res.end('[]');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  const errors: string[] = [];
  try {
    const store = new BridgeStore(':memory:');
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
        forwardQcResults: true,
        ...extraCfg,
      },
      store
    );
    const parsed = parseMindrayBsChemHl7Message(parseHl7Message(BS_RAW_QC_UA), BS_INST, BS_MAP);
    for (const msg of parsed.results!) {
      store.saveLabResult(msg, true);
    }
    await forwarder.flushOnce();
    for (const row of store.listResults(50)) {
      if (row.last_error) errors.push(row.last_error);
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  return { runs, createdMaterials, errors };
}

test('normalizeLot ignores case, separators and leading zeros', () => {
  assert.equal(normalizeLot('059326005'), '59326005');
  assert.equal(normalizeLot(' 0593-26005 '), '59326005');
  assert.equal(normalizeLot('bc5d2601'), 'BC5D2601');
  assert.equal(normalizeLot(''), '');
});

test('BS-240 QC with an unregistered lot auto-registers Bahan QC from analyzer target instead of using the old lot', async () => {
  const oldLot: GeneralLisQcMaterial = {
    id: 'qm-au-old',
    nama_bahan: 'CCM Lv1',
    level: '1',
    lot: '058126001',
    test_kode: 'AU',
    alat: 'Mindray BS-240',
    mean_target: 4.5,
    sd_target: 0.3,
    status_lot: 'aktif',
  };
  const { runs, createdMaterials, errors } = await runBsQcAgainst([oldLot]);
  assert.deepEqual(errors, []);
  assert.equal(createdMaterials.length, 2);
  const lv1 = createdMaterials.find((m) => m.level === '1')!;
  assert.equal(lv1.lot, '059326005');
  assert.equal(lv1.test_kode, 'AU');
  assert.equal(lv1.alat, 'Mindray BS-240');
  assert.equal(lv1.mean_target, 5.2);
  assert.equal(lv1.sd_target, 0.4);
  assert.equal(lv1.status_lot, 'baseline');
  assert.equal(lv1.tgl_kedaluwarsa, '2027-06-01');
  assert.equal(runs.length, 2);
  assert.ok(runs.every((r) => r.qc_material_id !== 'qm-au-old'));
  assert.equal(runs.find((r) => r.level === '1')!.zscore, 0.5);
});

test('BS-240 QC with autoCreateQcMaterial=false fails with a specific reason', async () => {
  const { runs, createdMaterials, errors } = await runBsQcAgainst([], { autoCreateQcMaterial: false });
  assert.equal(runs.length, 0);
  assert.equal(createdMaterials.length, 0);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /Sebab: AU: belum ada Bahan QC untuk kode tes ini/);
});

test('matchQcMaterialDetailed explains wrong analyzer, duplicates and unregistered lots', () => {
  const parsed = parseMindrayBsChemHl7Message(parseHl7Message(BS_RAW_QC_UA), BS_INST, BS_MAP);
  const msgLv1 = parsed.results![0];
  const item = msgLv1.items[0];
  const base: GeneralLisQcMaterial = {
    id: 'a',
    nama_bahan: 'CCM Lv1',
    level: '1',
    lot: '59326005',
    test_kode: 'AU',
    alat: 'Mindray BS-240',
    mean_target: 5,
    sd_target: 0.4,
    status_lot: 'baseline',
  };
  // Lot written without the leading zero still matches
  assert.equal(matchQcMaterialDetailed([base], item, msgLv1, '1', '059326005').material?.id, 'a');
  // Duplicate entries of the same lot pick the newest
  const dupA = { ...base, id: 'old', created_date: '2026-12-01T00:00:00Z' };
  const dupB = { ...base, id: 'new', created_date: '2026-12-10T00:00:00Z' };
  assert.equal(matchQcMaterialDetailed([dupA, dupB], item, msgLv1, '1', '059326005').material?.id, 'new');
  // Lot registered for another test level only
  const r = matchQcMaterialDetailed([{ ...base, level: '2' }], item, msgLv1, '1', '059326005');
  assert.equal(r.material, null);
  assert.match(r.reason!, /belum ada Bahan QC level 1/);
  // Different lot registered: do not evaluate against it
  const r2 = matchQcMaterialDetailed([{ ...base, lot: '058126001' }], item, msgLv1, '1', '059326005');
  assert.equal(r2.material, null);
  assert.equal(r2.lotNotRegistered, true);
  assert.match(r2.reason!, /lot 059326005 level 1 belum terdaftar \(lot terdaftar: 058126001\)/);
});

test('Mindray BC-30 QC extracts PID-3 lot, PID-7 exp, OBX-7 target mean/SD, auto-registers 8 CBC Bahan QC, and separates from BC-5150', async () => {
  const bc30Inst = {
    id: 'mindray-bc20s-30s-1',
    name: 'Mindray BC-30',
    driver: 'mindray-bc20s-30s' as const,
    enabled: true,
    transport: 'tcp-client' as const,
    host: '192.168.10.31',
    port: 5100,
  };
  const bcMappings = {
    'mindray-bc20s-30s': {
      WBC: { lisCode: 'LEU', name: 'Leukosit', multiplier: 1000, applyMultiplierIfUnitMatches: ['10*9', '10*3'], targetUnit: '/mm3', decimals: 0 },
      HGB: { lisCode: 'HB', name: 'Hemoglobin', targetUnit: 'g/dL' },
      PLT: { lisCode: 'TROM', name: 'Trombosit', multiplier: 1000, applyMultiplierIfUnitMatches: ['10*9', '10*3'], targetUnit: '/mm3', decimals: 0 },
      PDW: { lisCode: 'PDW', name: 'PDW' },
    },
  };
  // Exact live HL7 QC message captured from Mindray BC-30
  const rawBc30Qc = [
    'MSH|^~\\&|||||20261217103650||ORU^R01|11|Q|2.3.1||||||UNICODE',
    'PID|1||B1125H||||20260205000000',
    'OBR|1||1|00003^LJ QCR^99MRC|||20261119125800|||||||||||||||||HM',
    'OBX|1|IS|05001^Qc Level^99MRC||H||||||F',
    'OBX|2|IS|08002^Blood Mode^99MRC||W||||||F',
    'OBX|3|NM|6690-2^WBC^LN||7.6|10*9/L|19.8-24.8|L~N|||F',
    'OBX|7|NM|718-7^HGB^LN||13.3|g/dL|18.2-19.8|L~N|||F',
    'OBX|14|NM|777-3^PLT^LN||244|10*9/L|510-630|L~N|||F',
    'OBX|16|NM|32207-3^PDW^LN||17.1| |13.6-19.6|N|||F',
  ].join('\r');

  const parsed = parseMindrayBc20s30sMessage(parseHl7Message(rawBc30Qc), bc30Inst, bcMappings);
  assert.equal(parsed.kind, 'result');
  assert.ok(parsed.result);
  assert.equal(parsed.result.isQc, true);
  assert.equal(parsed.result.sampleId, 'QC-B1125H');
  assert.equal(parsed.result.deviceMetadata.qcLot, 'B1125H');
  assert.equal(parsed.result.deviceMetadata.qcExpDate, '20260205');
  assert.equal(parsed.result.deviceMetadata.qcLevel, 'H');

  const leuItem = parsed.result.items.find((i) => i.lisCode === 'LEU')!;
  const hbItem = parsed.result.items.find((i) => i.lisCode === 'HB')!;
  const tromItem = parsed.result.items.find((i) => i.lisCode === 'TROM')!;
  assert.equal(leuItem.qcTargetMean, 22300);
  assert.equal(leuItem.qcTargetSd, 1250);
  assert.equal(hbItem.qcTargetMean, 19);
  assert.equal(hbItem.qcTargetSd, 0.4);
  assert.equal(tromItem.qcTargetMean, 570000);
  assert.equal(tromItem.qcTargetSd, 30000);

  // Must NOT match a BC-5150 material with the same lot/test
  const bc5150Mat: GeneralLisQcMaterial = {
    id: 'm-5150',
    nama_bahan: 'BC-5D High',
    level: '3',
    lot: 'B1125H',
    test_kode: 'HB',
    alat: 'Mindray BC-5150',
    mean_target: 19,
    sd_target: 0.4,
    status_lot: 'baseline',
  };
  assert.equal(matchQcMaterialDetailed([bc5150Mat], hbItem, parsed.result, '3', 'B1125H').material, null);

  // Auto-registers Bahan QC for LEU, HB, TROM (skipping PDW) and posts QcRun entries
  const createdMaterials: GeneralLisQcMaterial[] = [];
  const createdRuns: GeneralLisQcRun[] = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    let body: Record<string, unknown> = {};
    if (req.method === 'POST' || req.method === 'PUT') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && url.pathname === '/api/entities/QcMaterial') return res.end(JSON.stringify(createdMaterials));
    if (req.method === 'POST' && url.pathname === '/api/entities/QcMaterial') {
      const m = { ...(body as unknown as GeneralLisQcMaterial), id: `qm-${createdMaterials.length + 1}` };
      createdMaterials.push(m);
      return res.end(JSON.stringify(m));
    }
    if (req.method === 'GET' && url.pathname === '/api/entities/QcRun') return res.end(JSON.stringify(createdRuns));
    if (req.method === 'POST' && url.pathname === '/api/entities/QcRun') {
      const r = { ...(body as unknown as GeneralLisQcRun), id: `qr-${createdRuns.length + 1}` };
      createdRuns.push(r);
      return res.end(JSON.stringify(r));
    }
    res.end('[]');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;
  try {
    const store = new BridgeStore(':memory:');
    const forwarder = new LisForwarder(
      {
        mode: 'base44',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/api/entities`,
        apiKey: 'k',
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: true,
      },
      store
    );
    store.saveLabResult(parsed.result, true);
    await forwarder.flushOnce();

    assert.deepEqual(
      createdMaterials.map((m) => [m.alat, m.test_kode, m.level, m.lot, m.tgl_kedaluwarsa, m.mean_target, m.sd_target]),
      [
        ['Mindray BC-30', 'LEU', '3', 'B1125H', '2026-02-05', 22300, 1250],
        ['Mindray BC-30', 'HB', '3', 'B1125H', '2026-02-05', 19, 0.4],
        ['Mindray BC-30', 'TROM', '3', 'B1125H', '2026-02-05', 570000, 30000],
      ]
    );
    assert.equal(createdRuns.length, 3);
    assert.ok(createdRuns.every((r) => r.status === 'ditolak' && r.aturan_dilanggar?.includes('1-3s')));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
