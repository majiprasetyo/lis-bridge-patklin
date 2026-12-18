import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it } from 'node:test';
import { loadTestMappings } from '../src/config.ts';
import { BridgeStore } from '../src/db/store.ts';
import { parseCaretiumXca30Block } from '../src/drivers/caretium-xca30.ts';
import {
  buildDiasysR910OrderResponse,
  parseDiasysR910Message,
} from '../src/drivers/diasys-r910.ts';
import {
  buildMindrayBc20s30sOrrResponse,
  parseMindrayBc20s30sMessage,
} from '../src/drivers/mindray-bc20s-30s.ts';
import { parseMindrayUa600Block } from '../src/drivers/mindray-ua600.ts';
import { parseSdBiosensorF200Message } from '../src/drivers/sdbiosensor-f200.ts';
import { parseSysmexXn330Message } from '../src/drivers/sysmex-xn330.ts';
import { AsciiStreamEngine } from '../src/engines/ascii-stream.ts';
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

    // Also verify Official Chapter 9 Table 9.2 TAB-delimited format (separate Date/Time/bare Sample ID, "+-" & "u")
    const parsedTab = parseMindrayUa600Block(
      [
        '2026-12-02',
        '14:35:08',
        '007',
        '',
        'UBG\tNormal 3.2 umol/L',
        'BIL\tNeg',
        '*KET\t+- 5 mg/dL',
        'BLO\tNeg',
        '*PRO\t+2 100 mg/dL',
        'NIT\tNeg',
        '*LEU\t+1 70 Leu/uL',
        'GLU\tNeg',
        'SG\t1.020',
        'pH\t6.0',
      ].join('\r\n'),
      inst,
      mappings
    );
    assert.ok(parsedTab);
    assert.equal(parsedTab.sampleId, '007');
    assert.equal(parsedTab.items.length, 10);
    assert.equal(parsedTab.deviceMetadata.measuredAt, '2026-12-02 14:35:08');
    assert.equal(parsedTab.items[0].completedAt, '2026-12-02 14:35:08');
    const ket = parsedTab.items.find((i) => i.rawCode === 'U-KET');
    assert.equal(ket?.lisCode, 'U-KET');
    assert.equal(ket?.value, '+- 5');
    assert.equal(ket?.unit, 'mg/dL');
    assert.equal(ket?.abnormalFlag, 'A');
    const bld = parsedTab.items.find((i) => i.rawCode === 'U-BLD');
    assert.equal(bld?.lisCode, 'U-BLD');
    const leu = parsedTab.items.find((i) => i.rawCode === 'U-LEU');
    assert.equal(leu?.lisCode, 'U-LEU');
    const glu = parsedTab.items.find((i) => i.rawCode === 'U-GLU');
    assert.equal(glu?.lisCode, 'U-GLU');
    assert.equal(parsed.items.every((i) => i.rawCode.startsWith('U-') && i.lisCode.startsWith('U-')), true);

    const store = new BridgeStore(':memory:');
    const rawId = store.logRaw(inst.id, 'IN', 'ASCII-BLOCK', 'NO. LAB-URN-600');
    parsed.rawLogId = rawId;
    const { outboxId } = store.saveLabResult(parsed, false);
    assert.equal(store.getDueOutboxItems(10).length, 1);
    store.markOutboxSent(outboxId);
    assert.equal(store.getSummaryStats().sentOutbox, 1);
    store.close();
  });

  it('Mindray BC-20s/30s driver handles HL7 v2.3.1 ORU^R01 unit conversion, QC ACK, histograms, and ORM->ORR', () => {
    const inst: InstrumentConfig = {
      id: 'mindray-bc20s-30s-1',
      name: 'Mindray BC-20s / BC-30s',
      driver: 'mindray-bc20s-30s',
      enabled: true,
      transport: 'tcp-server',
      options: {
        receivingApp: 'LIS-BRIDGE',
        receivingFacility: 'PATKLIN',
      },
    };

    // 1. Sample ORU^R01 with g/L, 10*9/L, H~N/L~N, ED histogram, and morphology flags
    const sampleHl7 = parseHl7Message(
      [
        'MSH|^~\\&|Mindray|BC-30s|||20261202101704||ORU^R01|12|P|2.3.1||||||UNICODE',
        'PID|1||RM-3001^^^^MR||^BUDI SANTOSO||19820123000000|Male',
        'OBR|1||LAB-BC30-01|00001^Automated Count^99MRC||20261202101300|20261202101635|||||||||||||||HM||||||||OP01',
        'OBX|1|IS|08002^Blood Mode^99MRC||W||||||F',
        'OBX|2|ST|01001^Remark^99MRC||Cek ulang||||||F',
        'OBX|3|NM|6690-2^WBC^LN||5.2|10*9/L|4.0-10.0|N|||F',
        'OBX|4|NM|718-7^HGB^LN||96|g/L|120-160|L~N|||F',
        'OBX|5|NM|786-4^MCHC^LN||330|g/L|320-360|N|||F',
        'OBX|6|NM|777-3^PLT^LN||235|10*9/L|100-300|N|||F',
        'OBX|7|NM|736-9^LYM%^LN||42.4|%|20.0-40.0|H~N|||F',
        'OBX|8|NM|10029^ MID %^99MRC||12.5|%|3.0-15.0|N|||F',
        'OBX|9|NM|10030^GRAN%^99MRC||45.1|%|50.0-70.0|L~N|||F',
        'OBX|10|IS|12014^Anemia^99MRC||T||||||F',
        'OBX|11|IS|12018^Thrombopenia^99MRC||F||||||F',
        'OBX|12|NM|15004^WBC Histogram. Meta Length^99MRC||1||||||F',
        'OBX|13|ED|15000^WBC Histogram. Binary^99MRC||^Application^Octer-stream^Base64^AAAA||||||F',
      ].join('\r')
    );

    const parsed = parseMindrayBc20s30sMessage(sampleHl7, inst, mappings);
    assert.equal(parsed.kind, 'result');
    assert.ok(parsed.result);
    assert.equal(parsed.result.isQc, false);
    assert.equal(parsed.result.sampleId, 'LAB-BC30-01');
    assert.equal(parsed.result.patientGender, 'M');
    assert.equal(parsed.result.items.length, 7); // ED, 15004, metadata, and IS flags excluded
    assert.equal(parsed.result.deviceMetadata.histogramsSkipped, '1');
    assert.ok(parsed.result.comments.includes('Remark: Cek ulang'));
    assert.ok(parsed.result.comments.includes('Flag: Anemia'));
    assert.equal(parsed.result.comments.some((c) => c.includes('Thrombopenia')), false);

    const wbc = parsed.result.items.find((i) => i.rawCode === 'WBC');
    const hgb = parsed.result.items.find((i) => i.rawCode === 'HGB');
    const mchc = parsed.result.items.find((i) => i.rawCode === 'MCHC');
    const plt = parsed.result.items.find((i) => i.rawCode === 'PLT');
    const lym = parsed.result.items.find((i) => i.rawCode === 'LYM%');
    const mid = parsed.result.items.find((i) => i.rawCode === 'MID%');
    assert.equal(wbc?.lisCode, 'LEU');
    assert.equal(wbc?.value, '5200');
    assert.equal(wbc?.unit, '/mm3');
    assert.equal(hgb?.lisCode, 'HB');
    assert.equal(hgb?.value, '9.6'); // 96 g/L -> 9.6 g/dL
    assert.equal(hgb?.unit, 'g/dL');
    assert.equal(hgb?.abnormalFlag, 'L~N');
    assert.equal(mchc?.value, '33.0'); // 330 g/L -> 33.0 g/dL
    assert.equal(plt?.lisCode, 'TROM');
    assert.equal(plt?.value, '235000');
    assert.equal(lym?.lisCode, 'DIFF-LIM');
    assert.equal(mid?.lisCode, 'MID%');

    // Verify exactUnitMatch: HGB already in g/dL MUST NOT be divided by 10!
    const hgbGdlHl7 = parseHl7Message(
      [
        'MSH|^~\\&|Mindray|BC-30s|||20261202101704||ORU^R01|13|P|2.3.1||||||UNICODE',
        'OBR|1||LAB-BC30-02|00001^Automated Count^99MRC',
        'OBX|1|NM|718-7^HGB^LN||14.2|g/dL|12.0-16.0|N|||F',
      ].join('\r')
    );
    const parsedGdl = parseMindrayBc20s30sMessage(hgbGdlHl7, inst, mappings);
    assert.equal(parsedGdl.result?.items[0].value, '14.2');
    assert.equal(parsedGdl.result?.items[0].unit, 'g/dL');

    // 2. QC ORU^R01 (MSH-11 = Q) -> ACK MUST mirror MSH-11 = Q and MSH-18 = UNICODE
    const qcHl7 = parseHl7Message(
      [
        'MSH|^~\\&|Mindray|BC-30s|||20261202102000||ORU^R01|88|Q|2.3.1||||||UNICODE',
        'PID|1||LOT-2611^^^^MR',
        'OBR|1||QC-FILE-01|00003^LJ QCR^99MRC',
        'OBX|1|NM|6690-2^WBC^LN||7.1|10*9/L||N|||F',
      ].join('\r')
    );
    const qcParsed = parseMindrayBc20s30sMessage(qcHl7, inst, mappings);
    assert.equal(qcParsed.result?.isQc, true);
    const qcAck = buildHl7Ack(qcHl7, 'AA');
    assert.match(qcAck, /\|ACK\^R01\|[^|]+\|Q\|2\.3\.1\|\|\|\|\|\|UNICODE/);
    assert.match(qcAck, /MSA\|AA\|88/);

    // 3. Bidirectional ORM^O01 -> ORR^O02 (ORC-2 and OBR-2 MUST match SampleID)
    const ormHl7 = parseHl7Message(
      [
        'MSH|^~\\&|Mindray|BC-30s|||20261202102500||ORM^O01|60|P|2.3.1||||||UNICODE',
        'ORC|RF||LAB-BC30-99||IP',
      ].join('\r')
    );
    const ormOutcome = parseMindrayBc20s30sMessage(ormHl7, inst, mappings);
    assert.equal(ormOutcome.kind, 'query');
    assert.equal(ormOutcome.querySampleId, 'LAB-BC30-99');

    const orr = buildMindrayBc20s30sOrrResponse(
      ormHl7,
      {
        sampleId: 'LAB-BC30-99',
        patientId: 'RM-9901',
        patientLastName: 'SANTOSO',
        patientFirstName: 'BUDI',
        patientDob: '19820123',
        patientGender: 'M',
        tests: [],
      },
      'LAB-BC30-99',
      inst
    );
    const parsedOrr = parseHl7Message(orr);
    assert.equal(parsedOrr.messageType, 'ORR^O02');
    assert.equal(parsedOrr.characterSet, 'UNICODE');
    assert.equal(parsedOrr.segments.find((s) => s.name === 'MSA')?.fields[2], '60');
    assert.equal(parsedOrr.segments.find((s) => s.name === 'ORC')?.fields[1], 'AF');
    assert.equal(parsedOrr.segments.find((s) => s.name === 'ORC')?.fields[2], 'LAB-BC30-99');
    assert.equal(parsedOrr.segments.find((s) => s.name === 'OBR')?.fields[2], 'LAB-BC30-99');
    assert.equal(parsedOrr.segments.find((s) => s.name === 'OBR')?.fields[24], 'HM');
  });

  it('AsciiStreamEngine splits back-to-back Mindray UA-600T COM3 batch records without losing Sample ID headers', async () => {
    const inst: InstrumentConfig = {
      id: 'mindray-ua600-1',
      name: 'Mindray UA-600T',
      driver: 'mindray-ua600',
      enabled: true,
      transport: 'tcp-server',
    };
    const blocks: string[] = [];
    const port = 15309;
    const engine = new AsciiStreamEngine({
      instrumentId: inst.id,
      transport: 'tcp-server',
      host: '127.0.0.1',
      port,
      idleTimeoutMs: 120,
      onBlock: (raw) => {
        blocks.push(raw);
      },
    });
    await engine.start();

    try {
      // Exact live byte pattern captured from Mindray UA-600T over COM3 (no blank line between records, blank line only between header and LEU..VC)
      const streamPayload = [
        '2026-12-17\r\n11:06:05\r\n000001\r\n\r\nLEU\tNeg.       \r\nNIT\tNeg.       \r\nURO\tNorm.      \r\nPRO\t300 mg/dL  \r\nPH\t5.0        \r\nBLD\t0.2 mg/dL  \r\nSG\t1.005      \r\nKET\tNeg.       \r\nBIL\tNeg.       \r\nGLU\t250 mg/dL  \r\nVC\tNeg.       \r\n',
        '2026-12-17\r\n11:06:11\r\n000002\r\n\r\nLEU\tNeg.       \r\nNIT\tNeg.       \r\nURO\tNorm.      \r\nPRO\tNeg.       \r\nPH\t6.5        \r\nBLD\t1 mg/dL    \r\nSG\t1.005      \r\nKET\tNeg.       \r\nBIL\tNeg.       \r\nGLU\tNeg.       \r\nVC\tNeg.       \r\n',
        '2026-12-17\r\n11:32:02\r\n000003\r\n\r\nLEU\tNeg.       \r\nNIT\tNeg.       \r\nURO\tNorm.      \r\nPRO\tNeg.       \r\nPH\t7.0        \r\nBLD\tNeg.       \r\nSG\t1.010      \r\nKET\tNeg.       \r\nBIL\tNeg.       \r\nGLU\tNeg.       \r\nVC\tNeg.       \r\n',
      ].join('');

      await new Promise<void>((resolve, reject) => {
        const client = net.createConnection({ host: '127.0.0.1', port }, () => {
          // Send in small 16-byte chunks like USB-Serial COM3
          const buf = Buffer.from(streamPayload, 'ascii');
          for (let off = 0; off < buf.length; off += 16) {
            client.write(buf.subarray(off, off + 16));
          }
          setTimeout(() => {
            client.end();
            resolve();
          }, 260);
        });
        client.on('error', reject);
      });

      assert.equal(blocks.length, 3);
      const parsed = blocks.map((b) => parseMindrayUa600Block(b, inst, mappings));
      assert.deepEqual(
        parsed.map((p) => [p?.sampleId, p?.items.length, p?.deviceMetadata.measuredAt]),
        [
          ['000001', 11, '2026-12-17 11:06:05'],
          ['000002', 11, '2026-12-17 11:06:11'],
          ['000003', 11, '2026-12-17 11:32:02'],
        ]
      );
    } finally {
      await engine.stop();
    }
  });

  it('Caretium XC-A30 driver parses live XC begin/end empty-barcode format, 5-column barcode format, and labeled print block to LED', () => {
    const inst: InstrumentConfig = {
      id: 'caretium-xca30-1',
      name: 'Caretium XC-A30',
      driver: 'caretium-xca30',
      enabled: true,
      transport: 'serial',
    };
    // Exact live payload captured from Caretium XC-A30 over COM3 @ 19200 (20-space empty barcode slot)
    const liveRes = parseCaretiumXca30Block(
      'XC begin\r\n3  1                      37  0.0\r\n5  2                      10  0.0\r\nXC end\r\n',
      inst,
      mappings
    );
    assert.equal(liveRes.length, 2);
    assert.equal(liveRes[0].sampleId, '1');
    assert.equal(liveRes[0].deviceMetadata.holeNo, '3');
    assert.equal(liveRes[0].items[0].lisCode, 'LED');
    assert.equal(liveRes[0].items[0].value, '37');
    assert.equal(liveRes[0].items[0].unit, 'mm/jam');
    assert.equal(liveRes[1].sampleId, '2');
    assert.equal(liveRes[1].deviceMetadata.holeNo, '5');
    assert.equal(liveRes[1].items[0].value, '10');

    // 5-column with barcode + compact 4-column
    const res1 = parseCaretiumXca30Block(
      '06 001 000000000000000001 37\r\n07 002 LK-261217-0002 15 0.0\r\n',
      inst,
      mappings
    );
    assert.equal(res1.length, 2);
    assert.equal(res1[0].sampleId, '001');
    assert.equal(res1[0].items[0].value, '37');
    assert.equal(res1[1].sampleId, 'LK-261217-0002');
    assert.equal(res1[1].items[0].value, '15');

    const res2 = parseCaretiumXca30Block('ID: 005\r\nHole: 12\r\nESR: 24 mm/h\r\n', inst, mappings);
    assert.equal(res2.length, 1);
    assert.equal(res2[0].sampleId, '005');
    assert.equal(res2[0].items[0].lisCode, 'LED');
    assert.equal(res2[0].items[0].value, '24');
  });

  it('BridgeStore.listResultsPaginated filters by date range, instrument, status, search query, and paginates', () => {
    const store = new BridgeStore(':memory:');
    const mk = (id: string, instId: string, sampleId: string) => ({
      instrumentId: instId,
      instrumentName: instId,
      driver: 'mindray-bc20s-30s' as const,
      protocol: 'HL7-MLLP',
      receivedAt: new Date().toISOString(),
      sampleId,
      isQc: false,
      comments: [],
      deviceMetadata: { tag: id },
      items: [{ rawCode: 'HGB', lisCode: 'HB', name: 'Hemoglobin', value: '13.0', unit: 'g/dL', valueType: 'numeric' as const, unmapped: false }],
    });

    const r1 = store.saveLabResult(mk('1', 'mindray-bc20s-30s-1', 'BUDI 001'), false);
    const r2 = store.saveLabResult(mk('2', 'mindray-bc20s-30s-1', 'SITI 002'), false);
    const r3 = store.saveLabResult(mk('3', 'mindray-ua600-1', '01'), false);
    store.markOutboxSent(r1.outboxId);
    store.markOutboxRetry(r2.outboxId, 3, 3, 'Not found', 1000);

    // Backdate r1 to yesterday in SQLite to test date filtering
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const ymd = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const todayStr = ymd(new Date());
    const yesterdayStr = ymd(yesterday);

    (store as any).db
      .prepare('UPDATE lab_results SET created_at = ? WHERE id = ?')
      .run(yesterday.toISOString(), r1.resultId);

    const todayOnly = store.listResultsPaginated({ dateFrom: todayStr, dateTo: todayStr, page: 1, pageSize: 1 });
    assert.equal(todayOnly.total, 2);
    assert.equal(todayOnly.totalPages, 2);
    assert.equal(todayOnly.rows.length, 1);
    assert.equal(todayOnly.rows[0].sample_id, '01');

    const todayPage2 = store.listResultsPaginated({ dateFrom: todayStr, dateTo: todayStr, page: 2, pageSize: 1 });
    assert.equal(todayPage2.rows[0].sample_id, 'SITI 002');

    const yesterdayOnly = store.listResultsPaginated({ dateFrom: yesterdayStr, dateTo: yesterdayStr });
    assert.equal(yesterdayOnly.total, 1);
    assert.equal(yesterdayOnly.rows[0].sample_id, 'BUDI 001');
    assert.equal(yesterdayOnly.rows[0].outbox_status, 'SENT');

    const failedOnly = store.listResultsPaginated({ status: 'FAILED' });
    assert.equal(failedOnly.total, 1);
    assert.equal(failedOnly.rows[0].sample_id, 'SITI 002');

    const searchBudi = store.listResultsPaginated({ q: 'budi' });
    assert.equal(searchBudi.total, 1);
    assert.equal(searchBudi.rows[0].sample_id, 'BUDI 001');

    const uaOnly = store.listResultsPaginated({ instrumentId: 'mindray-ua600-1' });
    assert.equal(uaOnly.total, 1);
    assert.equal(uaOnly.rows[0].sample_id, '01');

    store.close();
  });
});
