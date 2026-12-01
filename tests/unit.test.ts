import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadTestMappings } from '../src/config.ts';
import { BridgeStore } from '../src/db/store.ts';
import {
  buildDiasysR910OrderResponse,
  parseDiasysR910Message,
} from '../src/drivers/diasys-r910.ts';
import { parseMindrayUa600Block } from '../src/drivers/mindray-ua600.ts';
import { parseSdBiosensorF200Message } from '../src/drivers/sdbiosensor-f200.ts';
import { parseSysmexXn330Message } from '../src/drivers/sysmex-xn330.ts';
import { buildAstmFrame, calculateAstmChecksum } from '../src/engines/astm.ts';
import { buildHl7Ack, parseHl7Message } from '../src/engines/hl7-mllp.ts';
import type { InstrumentConfig } from '../src/types.ts';

const mappings = loadTestMappings(process.cwd());

describe('LIS Bridge Unit Tests (Protocol Parsers, Builders, SQLite Store)', () => {
  it('ASTM checksum matches DiaSys respons 910 manual frame example', () => {
    // From DiaSys respons 910 manual p.186: <STX>3L|1|N<CR><ETX>06<CR>
    const body = Buffer.from('3L|1|N\r\x03', 'ascii');
    assert.equal(calculateAstmChecksum(body), '06');

    const frame = buildAstmFrame(3, 'L|1|N\r', false);
    assert.equal(frame[0], 0x02);
    assert.equal(frame.subarray(frame.length - 4, frame.length - 2).toString('ascii'), '06');
  });

  it('Sysmex XN-330 driver parses ^^^^WBC^1 and separates QC samples', () => {
    const inst: InstrumentConfig = {
      id: 'sysmex-xn330-1',
      name: 'Sysmex XN-330',
      driver: 'sysmex-xn330',
      enabled: true,
      transport: 'tcp-server',
    };

    const patient = parseSysmexXn330Message(
      [
        'H|\\^&|||XN-330^00-22^12345|||||||P|E1394-97|20261201083000',
        'P|1||RM-1001||SANTOSO^BUDI||19850412|M',
        'O|1||^^LAB-HEM-001^M|^^^^WBC\\^^^^PLT|R|20261201082500|||||N',
        'R|1|^^^^WBC^1|8.45|10*3/uL|4.0-10.0|N||F||||20261201082900',
        'R|2|^^^^PLT^1|120|10*3/uL|150-450|L||F||||20261201082900',
        'L|1|N',
      ],
      inst,
      mappings
    );
    assert.ok(patient);
    assert.equal(patient.sampleId, 'LAB-HEM-001');
    assert.equal(patient.isQc, false);
    assert.equal(patient.items[0].lisCode, 'LEU');
    assert.equal(patient.items[0].value, '8450'); // 8.45 10*3/uL -> 8450 /mm3
    assert.equal(patient.items[0].unit, '/mm3');
    assert.equal(patient.items[1].lisCode, 'TROM');
    assert.equal(patient.items[1].value, '120000'); // 120 10*3/uL -> 120000 /mm3
    assert.equal(patient.items[1].abnormalFlag, 'L');

    const qc = parseSysmexXn330Message(
      [
        'H|\\^&|||XN-330',
        'O|1||^^QC-01^M|^^^^WBC|R||||||Q',
        'R|1|^^^^WBC^1|6.90|10*3/uL||N||F',
        'L|1|N',
      ],
      inst,
      mappings
    );
    assert.ok(qc);
    assert.equal(qc.isQc, true);
  });

  it('DiaSys respons 910 driver handles IDEE Query, Order Reply, and Result parsing', () => {
    const inst: InstrumentConfig = {
      id: 'diasys-r910-1',
      name: 'DiaSys respons 910',
      driver: 'diasys-r910',
      enabled: true,
      transport: 'tcp-server',
      options: {
        lisIdentifier: 'LIS-PATKLIN',
        instrumentIdentifier: 'DiasysTech^R910^280001',
      },
    };

    const query = parseDiasysR910Message(
      [
        'H|\\^&|||DiasysTech^R910^280001|||||||P|E1394-97|20261201091723',
        'Q|1|^0042250371||||||||||O',
        'L|1|N',
      ],
      inst,
      mappings
    );
    assert.equal(query.kind, 'query');
    assert.deepEqual(query.querySampleIds, ['0042250371']);

    const reply = buildDiasysR910OrderResponse(
      {
        sampleId: '0042250371',
        patientId: 'RM-1168',
        patientLastName: 'SARI',
        patientFirstName: 'DEWI',
        patientDob: '19900311',
        patientGender: 'F',
        sampleType: 'S',
        priority: 'R',
        tests: ['GLU', 'CRE'],
      },
      '0042250371',
      inst,
      query.senderId
    );
    assert.equal(reply.length, 4);
    assert.match(reply[2], /^O\|1\|0042250371\|\|\^\^\^GLU\\\^\^\^CRE\|R/);

    const result = parseDiasysR910Message(
      [
        'H|\\^&|||DiasysTech^R910^280001|||||LIS-PATKLIN||P|E1394-97|20261201092500',
        'P|1||RM-1168||SARI^DEWI||19900311|F',
        'O|1|0042250371||^^^GLU\\^^^CRE|R||||||||||S||||||||||F',
        'R|1|^^^GLU|215.4|mg/dL||>||F||5||202612010924',
        'R|2|^^^CRE|0.92|mg/dL||||F||5||202612010924',
        'L|1|N',
      ],
      inst,
      mappings
    );
    assert.equal(result.kind, 'result');
    assert.equal(result.result?.items[0].lisCode, 'GDS');
    assert.deepEqual(result.result?.items[0].lisCodeAliases, ['GDP', 'G2PP', 'GDS-BIO', 'GDMO-BIO']);
    assert.equal(result.result?.items[0].abnormalFlag, '>');
    assert.equal(result.result?.items[0].completedAt, '202612010924');
  });

  it('SD Biosensor STANDARD F200 driver parses HL7 v2.6 ORU^R01 and builds ACK AA', () => {
    const inst: InstrumentConfig = {
      id: 'sdbiosensor-f200-1',
      name: 'SD Biosensor STANDARD F200',
      driver: 'sdbiosensor-f200',
      enabled: true,
      transport: 'tcp-server',
    };

    const raw = [
      'MSH|^~\\&|STANDARD_F200|PATKLIN|LIS-BRIDGE|PATKLIN|20261201094000||ORU^R01^ORU_R01|F200CTRL99|P|2.6',
      'PID|1||RM-2044||WIJAYA^ANDI||19780920|M',
      'OBR|1|LAB-IMU-200|LAB-IMU-200|HBA1C^HbA1c|||20261201093900',
      'OBX|1|NM|HBA1C^HbA1c||7.8|%|4.0-6.0|H|||F|||20261201093955',
      'NTE|1|L|SerialNo:F200-ID-9981; LotNo:HBA2611A',
    ].join('\r');

    const hl7 = parseHl7Message(raw);
    const ack = buildHl7Ack(hl7, 'AA');
    assert.match(ack, /MSA\|AA\|F200CTRL99/);

    const parsed = parseSdBiosensorF200Message(hl7, inst, mappings);
    assert.ok(parsed);
    assert.equal(parsed.items[0].lisCode, 'HBA1C');
    assert.equal(parsed.deviceMetadata.serialNo, 'F200-ID-9981');
    assert.equal(parsed.deviceMetadata.lotNo, 'HBA2611A');
  });

  it('Mindray UA-600T driver parses 11-parameter ASCII urine strip and SQLite store queues outbox', () => {
    const inst: InstrumentConfig = {
      id: 'mindray-ua600-1',
      name: 'Mindray UA-600T',
      driver: 'mindray-ua600',
      enabled: true,
      transport: 'serial',
    };

    const parsed = parseMindrayUa600Block(
      [
        'Date: 2026-12-01 09:50:10',
        'NO.   LAB-URN-600',
        'UBG   Normal   3.2 umol/L',
        'BIL   Neg',
        '*KET  +1       15 mg/dL',
        'BLD   Neg',
        '*PRO  +2       100 mg/dL',
        'NIT   Neg',
        '*LEU  +1       70 Leu/uL',
        'GLU   Neg',
        'SG    1.020',
        'pH    6.0',
        'VC    Neg',
      ].join('\r\n'),
      inst,
      mappings
    );

    assert.ok(parsed);
    assert.equal(parsed.sampleId, 'LAB-URN-600');
    assert.equal(parsed.items.length, 11);

    const store = new BridgeStore(':memory:');
    const rawId = store.logRaw(inst.id, 'IN', 'ASCII-BLOCK', 'NO. LAB-URN-600');
    parsed.rawLogId = rawId;
    const { outboxId } = store.saveLabResult(parsed, false);
    assert.equal(store.getDueOutboxItems(10).length, 1);
    store.markOutboxSent(outboxId);
    assert.equal(store.getSummaryStats().sentOutbox, 1);
    store.close();
  });
});
