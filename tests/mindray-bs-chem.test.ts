import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BridgeStore } from '../src/db/store.ts';
import {
  buildMindrayBsChemAstmOrderResponse,
  buildMindrayBsChemGroupQueryResponses,
  buildMindrayBsChemQueryResponses,
  parseMindrayBsChemAstmMessage,
  parseMindrayBsChemHl7Message,
} from '../src/drivers/mindray-bs-chem.ts';
import { Hl7MllpEngine, MLLP, parseHl7Message, wrapMllp } from '../src/engines/hl7-mllp.ts';
import { LisForwarder } from '../src/lis/forwarder.ts';
import type { InstrumentConfig, TestMappingsConfig } from '../src/types.ts';

const INST: InstrumentConfig = {
  id: 'mindray-bs-chem-1',
  name: 'Mindray BS Chemistry Analyzer',
  driver: 'mindray-bs-chem',
  enabled: true,
  transport: 'tcp-server',
  host: '127.0.0.1',
  port: 0,
  options: { protocol: 'hl7' },
};

const MAPPINGS: TestMappingsConfig = {
  'mindray-bs-chem': {
    TBIL: { lisCode: 'BILT', name: 'Bilirubin Total', targetUnit: 'mg/dL' },
    ALT: { lisCode: 'SGPT', name: 'SGPT / ALT', targetUnit: 'U/L' },
    AST: { lisCode: 'SGOT', name: 'SGOT / AST', targetUnit: 'U/L' },
    UREA: { lisCode: 'UREUM', name: 'Ureum', targetUnit: 'mg/dL' },
    CREA: { lisCode: 'KREA', name: 'Kreatinin', targetUnit: 'mg/dL' },
    GLU: { lisCode: 'GDS', lisCodeAliases: ['GDP', 'G2PP'], name: 'Glukosa', targetUnit: 'mg/dL' },
  },
};

test('Mindray BS Chemistry HL7 ORU^R01 parses Sample (MSH-16=0), Calibration (1), and QC (2) per manual P/N 046-000978-00(3.0)', () => {
  // Exact manual example from p.32 (Sample result: Mike, barcode 12345678, TBil/ALT/AST + Serum Index)
  const sampleRaw = [
    'MSH|^~\\&|Company|Product|||20070415110202||ORU^R01|1|P|2.3.1||||0||ASCII|||',
    'PID|1||||Mike||19851001000000|M|||||||||||||||||||||||',
    'OBR|1|12345678|10|Company^Product|Y||20070413093253||||||||serum||||||||||||||||||||||||||||||||',
    'OBX|1|NM|2|TBil|100|umol/L||H|||F||100|20070413093253|||',
    'OBX|2|NM|5|ALT|98.2|U/L||H|||F||98.2|20070413093253|||',
    'OBX|3|NM|6|AST|26.4|U/L||N|||F||26.4|20070413093253|||',
    'OBX|4|NM|99|SI|0^1^0||||||F|||20070413093253|||',
  ].join('\r');

  const out = parseMindrayBsChemHl7Message(parseHl7Message(sampleRaw), INST, MAPPINGS);
  assert.equal(out.kind, 'result');
  assert.ok(out.result);
  assert.equal(out.result.sampleId, '12345678');
  assert.equal(out.result.patientName, 'Mike');
  assert.equal(out.result.sampleType, 'serum');
  assert.equal(out.result.isQc, false);
  assert.equal(out.result.deviceMetadata.serumIndex, '0^1^0');
  assert.equal(out.result.items.length, 3, 'SI stored in metadata, 3 chemistry items parsed');
  assert.equal(out.result.items[0].lisCode, 'BILT');
  assert.equal(out.result.items[0].value, '100');
  assert.equal(out.result.items[0].abnormalFlag, 'H');
  assert.equal(out.result.items[1].lisCode, 'SGPT');
  assert.equal(out.result.items[2].lisCode, 'SGOT');
  assert.equal(out.result.items[2].abnormalFlag, undefined, 'Normal flag N omitted');
  assert.ok(out.ack?.includes('ACK^R01'));
  assert.ok(out.ack?.includes('MSA|AA|1|Message accepted|||0'));

  // Calibration result (MSH-16=1, p.34)
  const calRaw = [
    'MSH|^~\\&|Company|Product|||20070330143737||ORU^R01|2|P|2.3.1||||1||ASCII|||',
    'OBR|1|6|ASO|Company^Product|||20070330120156||8||3|1^2^3|WATER^CALIB1^CALIB2|1111^2222^3333|20300101^20300101^20300101|0^2^3|L^L^L|797^843^1073|8|797&22|||',
  ].join('\r');
  const calOut = parseMindrayBsChemHl7Message(parseHl7Message(calRaw), INST, MAPPINGS);
  assert.equal(calOut.kind, 'calibration');
  assert.ok(calOut.ack?.includes('||||1||ASCII'));

  // QC result (MSH-16=2, p.35)
  const qcRaw = [
    'MSH|^~\\&|Company|Product|||20070416085858||ORU^R01|3|P|2.3.1||||2||ASCII|||',
    'OBR|1|7|AST|Company^Product|||20070416085729||||2|1^2|QUAL1^QUAL2|1111^2222|20300101^20300101||L^M|45^55|5^5|0.130291^0.137470||||||||',
  ].join('\r');
  const qcOut = parseMindrayBsChemHl7Message(parseHl7Message(qcRaw), INST, MAPPINGS);
  assert.equal(qcOut.kind, 'result');
  assert.equal(qcOut.result?.isQc, true);
  assert.equal(qcOut.results?.length, 2, 'Two packed controls (QUAL1^QUAL2) split into 2 per-level QC messages');
  assert.equal(qcOut.results?.[0].deviceMetadata.qcLot, '1111');
  assert.equal(qcOut.results?.[0].deviceMetadata.qcLevel, 'L');
  assert.equal(qcOut.results?.[1].deviceMetadata.qcLot, '2222');
  assert.equal(qcOut.results?.[1].deviceMetadata.qcLevel, 'M');
  assert.ok(qcOut.ack?.includes('||||2||ASCII'));
});

test('Mindray BS Chemistry HL7 QRY^Q02 builds QCK^Q02 + DSR^Q03 over live MLLP and ignores ACK^Q03', async () => {
  const qryRaw = [
    'MSH|^~\\&|Company|Product|||20070301193232||QRY^Q02|1|P|2.3.1||||||ASCII|||',
    'QRD|20070301193232|R|D|1|||RD|0019|OTH|||T|',
    'QRF|Product|20070301193241|20070301193241|||RCT|COR|ALL||',
  ].join('\r');

  const parsedQry = parseHl7Message(qryRaw);
  const outcome = parseMindrayBsChemHl7Message(parsedQry, INST, MAPPINGS);
  assert.equal(outcome.kind, 'query');
  assert.equal(outcome.querySampleId, '0019');

  const notFound = buildMindrayBsChemQueryResponses(parsedQry, null, '0019');
  assert.equal(notFound.length, 1);
  assert.ok(notFound[0].includes('QCK^Q02'));
  assert.ok(notFound[0].includes('QAK|SR|NF|'));

  const found = buildMindrayBsChemQueryResponses(
    parsedQry,
    {
      sampleId: '0019',
      patientId: '1212',
      patientFirstName: 'Tommy',
      patientGender: 'M',
      patientDob: '19620824',
      sampleType: 'S',
      priority: 'R',
      tests: ['1', '2', '5'],
    },
    '0019'
  );
  assert.equal(found.length, 2);
  assert.ok(found[0].includes('QCK^Q02') && found[0].includes('QAK|SR|OK|'));
  assert.ok(found[1].includes('DSR^Q03'));
  assert.ok(found[1].includes('DSP|3||Tommy|||'));
  assert.ok(found[1].includes('DSP|21||0019|||'));
  assert.ok(found[1].includes('DSP|29||1^^^|||'));
  assert.ok(found[1].includes('DSP|31||5^^^|||'));
  assert.ok(found[1].includes('DSC||'));

  // Verify Hl7MllpEngine sends both MLLP frames in order and sends nothing for ACK^Q03
  const port = 15251;
  const engine = new Hl7MllpEngine({
    instrumentId: INST.id,
    mode: 'tcp-server',
    host: '127.0.0.1',
    port,
    onMessage: (hl7) => {
      const o = parseMindrayBsChemHl7Message(hl7, INST, MAPPINGS);
      if (o.kind === 'ack') return null;
      if (o.kind === 'query') return found;
      return o.ack;
    },
  });
  await engine.start();

  try {
    const receivedFrames = await new Promise<string[]>((resolve, reject) => {
      const frames: string[] = [];
      let buf = Buffer.alloc(0);
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(wrapMllp(qryRaw));
      });
      client.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          const s = buf.indexOf(MLLP.VT);
          if (s === -1) break;
          const e = buf.indexOf(Buffer.from([MLLP.FS, MLLP.CR]), s + 1);
          if (e === -1) break;
          frames.push(buf.subarray(s + 1, e).toString('utf8'));
          buf = buf.subarray(e + 2);
        }
        if (frames.length === 2) {
          // Send ACK^Q03 and verify server does not echo back a 3rd frame
          client.write(
            wrapMllp('MSH|^~\\&|Company|Product|||20070301193242||ACK^Q03|1|P|2.3.1||||||ASCII|||\rMSA|AA|1|Message accepted|||0\rERR|0|\r')
          );
          setTimeout(() => {
            client.destroy();
            resolve(frames);
          }, 80);
        }
      });
      client.on('error', reject);
    });

    assert.equal(receivedFrames.length, 2);
    assert.ok(receivedFrames[0].includes('QCK^Q02'));
    assert.ok(receivedFrames[1].includes('DSR^Q03'));
  } finally {
    await engine.stop();
  }
});

test('Mindray BS Chemistry ASTM E1394-97 parses PR results, QR QC, CR calibration, and RQ host query', () => {
  const prRecords = [
    'H|\\^&|||Product Model^01.03.07.03^123456|||||||PR|1394-97|20090910102501',
    'P|1||PATIENT111||Smith^Tom^J||19600315|M|||A|||icteru||||||01|||||A1|002||||||||',
    'O|1|1^1^1|SAMPLE123|1^UREA^2^1\\2^CREA^2^1|R|20090910135300|20090910125300|||John|||||serum|Dr.Who|Department1|1|Dr.Tom||||||F|||||',
    'R|1|1^UREA^1^F|19.2^|mg/dL|15^40|N||F|||20090910134300|20090910135300|Product Model^123',
    'R|2|2^CREA^1^F|0.95^|mg/dL|0.6^1.3|N||F|||20090910134300|20090910135301|Product Model^123',
    'L|1|N',
  ];
  const res = parseMindrayBsChemAstmMessage(prRecords, INST, MAPPINGS);
  assert.equal(res.kind, 'result');
  assert.equal(res.result?.sampleId, 'SAMPLE123');
  assert.equal(res.result?.patientName, 'Smith Tom J');
  assert.equal(res.result?.isQc, false);
  assert.equal(res.result?.items.length, 2);
  assert.equal(res.result?.items[0].lisCode, 'UREUM');
  assert.equal(res.result?.items[0].value, '19.2');
  assert.equal(res.result?.items[1].lisCode, 'KREA');
  assert.equal(res.result?.items[1].value, '0.95');

  const rqRecords = [
    'H|\\^&|||Product Model^01.03.07.03^123456|||||||RQ|1394-97|20090910102501',
    'Q|1|^SAMPLE123||||||||||O',
    'L|1|N',
  ];
  const qRes = parseMindrayBsChemAstmMessage(rqRecords, INST, MAPPINGS);
  assert.equal(qRes.kind, 'query');
  assert.deepEqual(qRes.querySampleIds, ['SAMPLE123']);

  const nfReply = buildMindrayBsChemAstmOrderResponse(null, 'SAMPLE123');
  assert.equal(nfReply[1], 'L|1|I');

  const okReply = buildMindrayBsChemAstmOrderResponse(
    { sampleId: 'SAMPLE123', patientId: 'P1', patientLastName: 'Smith', tests: ['UREA', 'CREA'] },
    'SAMPLE123'
  );
  assert.ok(okReply[0].includes('|SA|'));
  assert.ok(okReply[2].includes('UREA^UREA^1^1\\CREA^CREA^1^1'));
});

test('Mindray BS-240 v4.0 cleans 6-decimal zeros, handles OBX-17 rerun, Normale flag, and PID-5 Name without barcode', () => {
  const raw = [
    'MSH|^~\\&|||||20261216100000||ORU^R01|1410|P|2.3.1||||0||ASCII|||',
    'PID|1410||||KARYA 001||19831219000000|M|||||||||||||||||||||||',
    'OBR|1||32|Mindray^BS-240|N||20261216095500||||||||Serum||||||||||||||||||||||||||||||||||',
    'OBX|1|NM|25|HDL C|57.000000|mg/dL|40.000000-|Normale|||F||56.786086|20261216095500|||0|',
    'OBX|2|NM|5|ALT|41.200000|U/L|0-40|H|||F||41.2|20261216095500|||0|',
    'OBX|3|NM|5|ALT|38.500000|U/L|0-40|N|||F||38.5|20261216095800|||1|',
  ].join('\r');

  const out = parseMindrayBsChemHl7Message(parseHl7Message(raw), INST, {
    'mindray-bs-chem': {
      'HDL-C': { lisCode: 'HDL', name: 'HDL Kolesterol', targetUnit: 'mg/dL' },
      ALT: { lisCode: 'SGPT', name: 'SGPT / ALT', targetUnit: 'U/L' },
    },
  });
  assert.equal(out.kind, 'result');
  assert.equal(out.result?.sampleId, 'KARYA 001');
  assert.equal(out.result?.deviceMetadata.dailySampleNo, '32');
  assert.equal(out.result?.items.length, 2, 'Rerun OBX-17=1 replaces original ALT result');
  assert.equal(out.result?.items[0].lisCode, 'HDL');
  assert.equal(out.result?.items[0].value, '57');
  assert.equal(out.result?.items[0].abnormalFlag, undefined, 'Normale normalized to normal');
  assert.equal(out.result?.items[1].lisCode, 'SGPT');
  assert.equal(out.result?.items[1].value, '38.5');
});

test('Mindray BS-240 live full English reagent names strip method suffix and round 6-decimal floats cleanly', () => {
  const raw = [
    'MSH|^~\\&|||||20261216111835||ORU^R01|2|P|2.3.1||||0||ASCII|||',
    'PID|3|||||||O|||||||||||||||||||||||',
    'OBR|3|SUHARTONO |6|^|N|20261216104604|20261216104539|20261216104539||1^9||||20261216104539|Serum|||||||||||||||||||||||||||||||||',
    'OBX|1|NM||Creatinine (Sarcosine Oxidase Method)|3.360198|mg/dL|-|N|||F||3.360198|20261216111813|||0|',
    'OBX|2|NM||Urea|61.417638|mg/dL|-|N|||F||61.417638|20261216111513|||0|',
    'OBX|3|NM||Glucose (GOD-POD Method)|89.796766|mg/dL|-|N|||F||89.796766|20261216111513|||0|',
    'OBX|4|NM||Alanine Aminotransferase|9.903382|U/L|-|N|||F||9.903382|20261216111513|||0|',
  ].join('\r');

  const out = parseMindrayBsChemHl7Message(parseHl7Message(raw), INST, {
    'mindray-bs-chem': {
      CREATININE: { lisCode: 'KREA', name: 'Kreatinin', targetUnit: 'mg/dL', decimals: 2 },
      UREA: { lisCode: 'UREUM', name: 'Ureum', targetUnit: 'mg/dL', decimals: 1 },
      GLUCOSE: { lisCode: 'GDS', name: 'Glukosa', targetUnit: 'mg/dL', decimals: 1 },
      'ALANINE AMINOTRANSFERASE': { lisCode: 'SGPT', name: 'SGPT / ALT', targetUnit: 'U/L', decimals: 1 },
    },
  });
  assert.equal(out.kind, 'result');
  assert.equal(out.result?.sampleId, 'SUHARTONO');
  assert.deepEqual(
    out.result?.items.map((i) => [i.lisCode, i.value, i.unmapped]),
    [
      ['KREA', '3.36', false],
      ['UREUM', '61.4', false],
      ['GDS', '89.8', false],
      ['SGPT', '9.9', false],
    ]
  );
});

test('Mindray BS-240 Dual Bidirectional Worklist routes LK-* to LIS Umum and MCU-* to MCU Haji with exact Channel No.', async () => {
  const bsMappings: TestMappingsConfig = {
    'mindray-bs-chem': {
      'GLU-G': { lisCode: 'GDS', lisCodeAliases: ['GDP', 'G2PP'], channelNo: '1', name: 'Glukosa', targetUnit: 'mg/dL' },
      ALT: { lisCode: 'SGPT', channelNo: '2', name: 'SGPT / ALT', targetUnit: 'U/L' },
      AST: { lisCode: 'SGOT', channelNo: '3', name: 'SGOT / AST', targetUnit: 'U/L' },
      TP: { lisCode: 'TP', channelNo: '4', name: 'Protein Total', targetUnit: 'g/dL' },
      TG: { lisCode: 'TG', channelNo: '5', name: 'Trigliserida', targetUnit: 'mg/dL' },
      TC: { lisCode: 'CHOL', channelNo: '6', name: 'Kolesterol Total', targetUnit: 'mg/dL' },
      'HDL-C': { lisCode: 'HDL', channelNo: '7', name: 'HDL', targetUnit: 'mg/dL' },
      'CREA-S': { lisCode: 'KREA', channelNo: '8', name: 'Kreatinin', targetUnit: 'mg/dL' },
      UA: { lisCode: 'AU', channelNo: '9', name: 'Asam Urat', targetUnit: 'mg/dL' },
      UREA: { lisCode: 'UREUM', channelNo: '10', name: 'Ureum', targetUnit: 'mg/dL' },
      // No channelNo -> must NOT be ordered on BS-240 (run on SD Biosensor F200 instead)
      HBA1C: { lisCode: 'HBA1C', name: 'HbA1c', targetUnit: '%' },
    },
  };

  // Mock LIS Umum + MCU Haji HTTP server on ephemeral port
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const qParam = url.searchParams.get('q');
    const q = qParam ? (JSON.parse(qParam) as Record<string, string>) : {};
    res.setHeader('content-type', 'application/json');

    // --- LIS Umum endpoints (/lis/...) ---
    if (url.pathname === '/lis/Specimen') {
      if (q.barcode === 'LK-261216-0005-SRM') {
        res.end(JSON.stringify([{ id: 'sp-1', order_id: 'ord-1', no_lab: 'LK-261216-0005', barcode: 'LK-261216-0005-SRM', jenis_spesimen: 'Serum' }]));
        return;
      }
      if (q.barcode === 'LK-261216-0006-EDTA') {
        res.end(JSON.stringify([{ id: 'sp-2', order_id: 'ord-2', no_lab: 'LK-261216-0006', barcode: 'LK-261216-0006-EDTA', jenis_spesimen: 'Darah EDTA' }]));
        return;
      }
      res.end('[]');
      return;
    }
    if (url.pathname === '/lis/Order/ord-1') {
      res.end(JSON.stringify({ id: 'ord-1', no_lab: 'LK-261216-0005', patient_id: 'PAT-5', nama_pasien: 'BUDI SANTOSO', tgl_lahir: '1980-05-12', jenis_kelamin: 'L', prioritas: 'rutin', status: 'diterima' }));
      return;
    }
    if (url.pathname === '/lis/Order/ord-2') {
      res.end(JSON.stringify({ id: 'ord-2', no_lab: 'LK-261216-0006', patient_id: 'PAT-6', nama_pasien: 'SITI AMINAH', status: 'diterima' }));
      return;
    }
    if (url.pathname === '/lis/OrderItem') {
      if (q.order_id === 'ord-1') {
        // Patient ordered: GDS (ch 1), SGPT (ch 2), CHOL (ch 6), KREA (ch 8), plus HB (hematology) & HBA1C (F200) & already-done UREUM
        res.end(JSON.stringify([
          { id: 'oi-1', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'GDS', test_nama: 'Glukosa Sewaktu', status: 'menunggu' },
          { id: 'oi-2', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'SGPT', test_nama: 'SGPT/ALT', status: 'menunggu' },
          { id: 'oi-3', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'CHOL', test_nama: 'Kolesterol Total', status: 'menunggu' },
          { id: 'oi-4', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'KREA', test_nama: 'Kreatinin', status: 'menunggu' },
          { id: 'oi-5', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'HB', test_nama: 'Hemoglobin', status: 'menunggu' },
          { id: 'oi-6', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'HBA1C', test_nama: 'HbA1c', status: 'menunggu' },
          { id: 'oi-7', order_id: 'ord-1', no_lab: 'LK-261216-0005', test_kode: 'UREUM', test_nama: 'Ureum', status: 'diperiksa' },
        ]));
        return;
      }
      if (q.order_id === 'ord-2') {
        // Hematology-only order -> BS-240 must return NF
        res.end(JSON.stringify([
          { id: 'oi-8', order_id: 'ord-2', no_lab: 'LK-261216-0006', test_kode: 'HB', test_nama: 'Hemoglobin', status: 'menunggu' },
        ]));
        return;
      }
      res.end('[]');
      return;
    }

    // --- MCU Haji Base44 endpoints (/mcu/...) ---
    if (url.pathname === '/mcu/Sample') {
      res.end('[]'); // Simulate barcode with -SERUM suffix not pre-registered in Sample (falls back to PendaftaranMCU)
      return;
    }
    if (url.pathname === '/mcu/PendaftaranMCU') {
      if (q.nomor_registrasi === 'MCU-1448-1612-001') {
        res.end(JSON.stringify([{ id: 'pend-1', jemaah_id: 'jem-1', nomor_registrasi: 'MCU-1448-1612-001', status: 'Aktif' }]));
        return;
      }
      res.end('[]');
      return;
    }
    if (url.pathname === '/mcu/JemaahHaji/jem-1') {
      res.end(JSON.stringify({ id: 'jem-1', nama_jemaah: 'KARYA', jenis_kelamin: 'L', tanggal_lahir: '1983-12-19' }));
      return;
    }
    if (url.pathname === '/mcu/MCUPemeriksaanItem') {
      if (q.pendaftaran_id === 'pend-1') {
        // Both KIM-001 (GDP) and KIM-002 (G2PP) pending -> deduplicated to channel '1'
        // KIM-003 (HbA1c) & HEM-001 -> skipped
        // KIM-006 (Ureum) already 'Hasil tersedia' -> skipped
        res.end(JSON.stringify([
          { id: 'mi-1', pendaftaran_id: 'pend-1', kode: 'KIM-001', nama: 'Glukosa Puasa', status: 'Sampel diterima' },
          { id: 'mi-2', pendaftaran_id: 'pend-1', kode: 'KIM-002', nama: 'Glukosa 2 Jam PP', status: 'Belum' },
          { id: 'mi-3', pendaftaran_id: 'pend-1', kode: 'KIM-003', nama: 'HbA1c', status: 'Belum' },
          { id: 'mi-4', pendaftaran_id: 'pend-1', kode: 'KIM-004', nama: 'Kolesterol Total', status: 'Belum' },
          { id: 'mi-5', pendaftaran_id: 'pend-1', kode: 'KIM-006', nama: 'Ureum', status: 'Hasil tersedia' },
          { id: 'mi-6', pendaftaran_id: 'pend-1', kode: 'KIM-007', nama: 'Kreatinin', status: 'Belum' },
          { id: 'mi-7', pendaftaran_id: 'pend-1', kode: 'KIM-009', nama: 'SGPT / ALT', status: 'Belum' },
          { id: 'mi-8', pendaftaran_id: 'pend-1', kode: 'HEM-001', nama: 'Hemoglobin', status: 'Belum' },
        ]));
        return;
      }
      res.end('[]');
      return;
    }

    res.end('[]');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as net.AddressInfo).port;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs240-bidir-'));
  const store = new BridgeStore(path.join(tmpDir, 'bridge.db'));

  try {
    const forwarder = new LisForwarder(
      {
        mode: 'dual',
        base44ApiBaseUrl: `http://127.0.0.1:${port}/mcu`,
        apiKey: 'mcu-key',
        generalLis: {
          apiBaseUrl: `http://127.0.0.1:${port}/lis`,
          apiKey: 'lis-key',
        },
        resultEndpointUrl: '',
        orderQueryEndpointUrl: '',
        timeoutMs: 3000,
        retryIntervalMs: 5000,
        maxRetries: 1,
        forwardQcResults: false,
      },
      store,
      bsMappings
    );

    // 1. LIS Umum barcode -> only BS-240 channels ['1', '2', '6', '8']
    const lkOrder = await forwarder.lookupOrderForSample('LK-261216-0005-SRM', 'mindray-bs-chem');
    assert.ok(lkOrder);
    assert.equal(lkOrder.patientFirstName, 'BUDI');
    assert.equal(lkOrder.patientLastName, 'SANTOSO');
    assert.deepEqual(lkOrder.tests, ['1', '2', '6', '8']);

    const qryLk = parseHl7Message(
      'MSH|^~\\&|||||20261216113000||QRY^Q02|11|P|2.3.1||||||ASCII|||\rQRD|20261216113000|R|D|1|||RD|LK-261216-0005-SRM|OTH|||T|\rQRF||||||RCT|COR|ALL||\r'
    );
    const repliesLk = buildMindrayBsChemQueryResponses(qryLk, lkOrder, 'LK-261216-0005-SRM');
    assert.equal(repliesLk.length, 2);
    assert.ok(repliesLk[0].includes('QAK|SR|OK|'));
    // Verify MSH-15 is empty on DSR^Q03 query response (per Mindray BS-240 v4.0 spec)
    const dsrMshFields = repliesLk[1].split('\r')[0].split('|');
    assert.equal(dsrMshFields[14], '', 'MSH-15 must be empty on query response DSR^Q03');
    assert.ok(repliesLk[1].includes('DSP|21||LK-261216-0005-SRM|||'));
    assert.ok(repliesLk[1].includes('DSP|29||1^^^|||'));
    assert.ok(repliesLk[1].includes('DSP|30||2^^^|||'));
    assert.ok(repliesLk[1].includes('DSP|31||6^^^|||'));
    assert.ok(repliesLk[1].includes('DSP|32||8^^^|||'));

    // 2. MCU Haji barcode with -SERUM suffix -> deduplicated channels ['1', '6', '8', '2'], skips HbA1c/Hem/completed Ureum
    const mcuOrder = await forwarder.lookupOrderForSample('MCU-1448-1612-001-SERUM', 'mindray-bs-chem');
    assert.ok(mcuOrder);
    assert.equal(mcuOrder.patientLastName, 'KARYA');
    assert.deepEqual(mcuOrder.tests, ['1', '6', '8', '2']);

    const qryMcu = parseHl7Message(
      'MSH|^~\\&|||||20261216113005||QRY^Q02|12|P|2.3.1||||||ASCII|||\rQRD|20261216113005|R|D|2|||RD|MCU-1448-1612-001-SERUM|OTH|||T|\rQRF||||||RCT|COR|ALL||\r'
    );
    const repliesMcu = buildMindrayBsChemQueryResponses(qryMcu, mcuOrder, 'MCU-1448-1612-001-SERUM');
    assert.equal(repliesMcu.length, 2);
    // Ensure DSP|22 Sample IDs for the two distinct barcodes do NOT collide
    const lkSampleNo = /DSP\|22\|\|(\d+)\|\|\|/.exec(repliesLk[1])?.[1];
    const mcuSampleNo = /DSP\|22\|\|(\d+)\|\|\|/.exec(repliesMcu[1])?.[1];
    assert.ok(lkSampleNo && mcuSampleNo && lkSampleNo !== mcuSampleNo, 'Distinct barcodes must receive distinct DSP|22 Sample IDs');

    // 3. Hematology-only LIS order -> returns null so BS-240 receives QAK|SR|NF|
    const hemOnly = await forwarder.lookupOrderForSample('LK-261216-0006-EDTA', 'mindray-bs-chem');
    assert.equal(hemOnly, null);
    const repliesNf = buildMindrayBsChemQueryResponses(qryLk, hemOnly, 'LK-261216-0006-EDTA');
    assert.equal(repliesNf.length, 1);
    assert.ok(repliesNf[0].includes('QAK|SR|NF|'));

    // 4. Channel No. fallback parsing when OBX-4 is blank/unrecognized but OBX-3 has Channel No. '8' (CREA-S)
    const chFallbackRaw = [
      'MSH|^~\\&|||||20261216114000||ORU^R01|9|P|2.3.1||||0||ASCII|||',
      'PID|1||||KARYA||19831219000000|M|||||||||||||||||||||||',
      'OBR|1|MCU-1448-1612-001-SERUM|1002|^|N||20261216113900||||||||Serum|||||||||||||||||||||||||||||||||',
      'OBX|1|NM|8||0.92|mg/dL|-|N|||F||0.92|20261216113900|||0|',
    ].join('\r');
    const chParsed = parseMindrayBsChemHl7Message(parseHl7Message(chFallbackRaw), INST, bsMappings);
    assert.equal(chParsed.kind, 'result');
    assert.equal(chParsed.result?.items[0].lisCode, 'KREA');
    assert.equal(chParsed.result?.items[0].unmapped, false);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Mindray BS-240 Group Download by time range (QRF-2..QRF-3) emits QCK^Q02 + sequenced DSR^Q03 with DSC|1|..DSC||', () => {
  const groupQryRaw = [
    'MSH|^~\\&|||||20261216120749||QRY^Q02|1|P|2.3.1||||||ASCII|||',
    'QRD|20261216120749|R|D|1|||RD||OTH|||T|',
    'QRF||20261216000000|20261216120725|||RCT|COR|ALL||',
  ].join('\r');
  const parsed = parseHl7Message(groupQryRaw);
  const outcome = parseMindrayBsChemHl7Message(parsed, INST, MAPPINGS);
  assert.equal(outcome.kind, 'query');
  assert.equal(outcome.isGroupQuery, true);
  assert.equal(outcome.queryStartTime, '20261216000000');
  assert.equal(outcome.queryEndTime, '20261216120725');

  const empty = buildMindrayBsChemGroupQueryResponses(parsed, []);
  assert.ok(empty.qck.includes('QAK|SR|NF|'));
  assert.equal(empty.dsrs.length, 0);

  const batch = buildMindrayBsChemGroupQueryResponses(parsed, [
    { sampleId: 'LK-261216-0005-SRM', patientFirstName: 'BUDI', patientLastName: 'SANTOSO', tests: ['1', '6'] },
    { sampleId: 'MCU-1448-1612-007', patientLastName: 'KARYA', tests: ['1'] },
  ]);
  assert.ok(batch.qck.includes('QAK|SR|OK|'));
  assert.equal(batch.dsrs.length, 2);
  assert.ok(batch.dsrs[0].includes('DSP|21||LK-261216-0005-SRM|||'));
  assert.ok(batch.dsrs[0].includes('DSC|1|'), 'Non-final DSR in group must carry continuation pointer DSC|1|');
  assert.ok(batch.dsrs[1].includes('DSP|21||MCU-1448-1612-007|||'));
  assert.ok(batch.dsrs[1].includes('DSC||'), 'Final DSR in group must carry empty DSC||');
});
