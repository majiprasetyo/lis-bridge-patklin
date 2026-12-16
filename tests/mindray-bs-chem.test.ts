import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import {
  buildMindrayBsChemAstmOrderResponse,
  buildMindrayBsChemQueryResponses,
  parseMindrayBsChemAstmMessage,
  parseMindrayBsChemHl7Message,
} from '../src/drivers/mindray-bs-chem.ts';
import { Hl7MllpEngine, MLLP, parseHl7Message, wrapMllp } from '../src/engines/hl7-mllp.ts';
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
  assert.equal(qcOut.result?.items.length, 2);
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
