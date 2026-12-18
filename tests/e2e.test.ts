import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { LisBridgeApp } from '../src/bridge.ts';
import { loadTestMappings } from '../src/config.ts';
import type { AppConfig, NormalizedLabMessage } from '../src/types.ts';
import { runDiasysR910IdeeQuery } from '../simulators/sim-diasys-r910.ts';
import {
  buildSampleMindrayBc20s30sOrm,
  buildSampleMindrayBc20s30sOru,
  sendMindrayBc20s30sMessage,
} from '../simulators/sim-mindray-bc20s-30s.ts';
import {
  buildUa600Table92Frame,
  sendMindrayUa600RawTcp,
  sendMindrayUa600Tcp,
} from '../simulators/sim-mindray-ua600.ts';
import { sendHl7MllpMessage } from '../simulators/sim-sdbiosensor-f200.ts';
import { sendAstmSession } from '../simulators/sim-sysmex-xn330.ts';

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('LIS Bridge Patklin End-to-End (5 Analyzers)', () => {
  const receivedByLis: NormalizedLabMessage[] = [];
  let mockLisServer: http.Server;
  let mockLisPort = 0;
  let app: LisBridgeApp;

  const ports = {
    xn330: 15100,
    bc20s: 15150,
    r910: 16669,
    f200: 15200,
    ua600: 15300,
  };

  before(async () => {
    // 1. Start mock LIS HTTP API server (receives POST /results and answers GET /orders/:sid)
    mockLisServer = http.createServer(async (req, res) => {
      if (req.method === 'POST' && req.url === '/api/lis/results') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as NormalizedLabMessage;
        receivedByLis.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (req.method === 'GET' && req.url === '/api/lis/orders/0042250371') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sampleId: '0042250371',
            patientId: 'RM-1168',
            patientLastName: 'SARI',
            patientFirstName: 'DEWI',
            patientDob: '19900311',
            patientGender: 'F',
            sampleType: 'S',
            priority: 'R',
            tests: ['GLU', 'CRE', 'AST'],
          })
        );
        return;
      }

      if (req.method === 'GET' && req.url === '/api/lis/orders/LAB-BC30-001') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sampleId: 'LAB-BC30-001',
            patientId: 'RM-3001',
            patientLastName: 'SANTOSO',
            patientFirstName: 'BUDI',
            patientDob: '19820123',
            patientGender: 'M',
            tests: [],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      mockLisServer.listen(0, '127.0.0.1', () => {
        const addr = mockLisServer.address();
        mockLisPort = typeof addr === 'object' && addr ? addr.port : 0;
        resolve();
      });
    });

    // 2. Start LIS Bridge App with in-memory SQLite DB
    const mappings = loadTestMappings(process.cwd());
    const config: AppConfig = {
      lis: {
        resultEndpointUrl: `http://127.0.0.1:${mockLisPort}/api/lis/results`,
        orderQueryEndpointUrl: `http://127.0.0.1:${mockLisPort}/api/lis/orders`,
        apiKey: 'test-token',
        timeoutMs: 3000,
        retryIntervalMs: 1000,
        maxRetries: 3,
        forwardQcResults: false,
      },
      web: { host: '127.0.0.1', port: 0 },
      instruments: [
        {
          id: 'sysmex-xn330-1',
          name: 'Sysmex XN-330',
          driver: 'sysmex-xn330',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: ports.xn330,
        },
        {
          id: 'diasys-r910-1',
          name: 'DiaSys respons 910',
          driver: 'diasys-r910',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: ports.r910,
          options: {
            lisIdentifier: 'LIS-PATKLIN',
            instrumentIdentifier: 'DiasysTech^R910^280001',
          },
        },
        {
          id: 'sdbiosensor-f200-1',
          name: 'SD Biosensor STANDARD F200',
          driver: 'sdbiosensor-f200',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: ports.f200,
        },
        {
          id: 'mindray-ua600-1',
          name: 'Mindray UA-600T',
          driver: 'mindray-ua600',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: ports.ua600,
        },
        {
          id: 'mindray-bc20s-30s-1',
          name: 'Mindray BC-20s / BC-30s',
          driver: 'mindray-bc20s-30s',
          enabled: true,
          transport: 'tcp-server',
          host: '127.0.0.1',
          port: ports.bc20s,
          options: {
            receivingApp: 'LIS-BRIDGE',
            receivingFacility: 'PATKLIN',
            ignoreHeartbeatByte: true,
          },
        },
      ],
    };

    app = new LisBridgeApp(config, mappings, ':memory:');
    await app.start();
  });

  after(async () => {
    await app.stop();
    await new Promise<void>((resolve) => mockLisServer.close(() => resolve()));
  });

  it('1. Sysmex XN-330: parses ASTM CBC/DIFF patient result and skips QC from LIS forwarding', async () => {
    // Patient sample
    await sendAstmSession('127.0.0.1', ports.xn330, [
      'H|\\^&|||XN-330^00-22^12345|||||||P|E1394-97|20261201083000',
      'P|1||RM-1001||SANTOSO^BUDI||19850412|M',
      'O|1||^^LAB-HEM-001^M|^^^^WBC\\^^^^HGB\\^^^^PLT|R|20261201082500|||||N',
      'R|1|^^^^WBC^1|8.45|10*3/uL|4.0-10.0|N||F||||20261201082900',
      'R|2|^^^^HGB^1|14.8|g/dL|13.0-17.5|N||F||||20261201082900',
      'R|3|^^^^PLT^1|120|10*3/uL|150-450|L||F||||20261201082900',
      'L|1|N',
    ]);

    // QC sample (Action Code = Q)
    await sendAstmSession('127.0.0.1', ports.xn330, [
      'H|\\^&|||XN-330^00-22^12345|||||||P|E1394-97|20261201083500',
      'P|1',
      'O|1||^^QC-L1-01^M|^^^^WBC|R|20261201083400|||||Q',
      'R|1|^^^^WBC^1|6.90|10*3/uL||N||F||||20261201083500',
      'L|1|N',
    ]);

    await waitFor(() => receivedByLis.some((m) => m.sampleId === 'LAB-HEM-001'));
    await new Promise((r) => setTimeout(r, 150));

    const msg = receivedByLis.find((m) => m.sampleId === 'LAB-HEM-001');
    assert.ok(msg);
    assert.equal(msg.driver, 'sysmex-xn330');
    assert.equal(msg.isQc, false);
    assert.equal(msg.items.length, 3);
    assert.equal(msg.items[0].lisCode, 'LEU');
    assert.equal(msg.items[0].value, '8450');
    assert.equal(msg.items[2].lisCode, 'TROM');
    assert.equal(msg.items[2].value, '120000');
    assert.equal(msg.items[2].abnormalFlag, 'L');

    // QC should be stored locally, NOT forwarded to LIS
    assert.equal(receivedByLis.some((m) => m.sampleId === 'QC-L1-01'), false);
    assert.equal(app.store.getSummaryStats().qcCount, 1);
  });

  it('2. DiaSys respons 910: answers Bidirectional IDEE Host Query and forwards ASTM results', async () => {
    const reply = await runDiasysR910IdeeQuery('127.0.0.1', ports.r910, '0042250371');
    assert.equal(reply.length, 4);
    assert.match(reply[0], /^H\|\\\^&\|\|\|LIS-PATKLIN\|\|\|\|\|DiasysTech\^R910\^280001/);
    assert.match(reply[1], /^P\|1\|\|RM-1168\|\|SARI\^DEWI\|\|19900311\|F/);
    assert.match(reply[2], /^O\|1\|0042250371\|\|\^\^\^GLU\\\^\^\^CRE\\\^\^\^AST\|R/);
    assert.equal(reply[3], 'L|1|N');

    await sendAstmSession('127.0.0.1', ports.r910, [
      'H|\\^&|||DiasysTech^R910^280001|||||LIS-PATKLIN||P|E1394-97|20261201092500',
      'P|1||RM-1168||SARI^DEWI||19900311|F',
      'O|1|0042250371||^^^GLU\\^^^CRE|R||||||||||S||||||||||F',
      'R|1|^^^GLU|215.4|mg/dL||>||F||5||202612010924',
      'R|2|^^^CRE|0.92|mg/dL||||F||5||202612010924',
      'L|1|N',
    ]);

    await waitFor(() => receivedByLis.some((m) => m.sampleId === '0042250371'));
    const msg = receivedByLis.find((m) => m.sampleId === '0042250371');
    assert.ok(msg);
    assert.equal(msg.driver, 'diasys-r910');
    assert.equal(msg.items[0].lisCode, 'GDS');
    assert.equal(msg.items[0].abnormalFlag, '>');
    assert.equal(msg.items[0].completedAt, '202612010924');
  });

  it('3. SD Biosensor STANDARD F200: receives HL7 v2.6 MLLP ORU^R01, returns ACK CA (PCD-01), extracts NTE metadata', async () => {
    const oru = [
      'MSH|^~\\&|STANDARD_F200|PATKLIN|LIS-BRIDGE|PATKLIN|20261201094000||ORU^R01^ORU_R01|F200CTRL99|P|2.6',
      'PID|1||RM-2044||WIJAYA^ANDI||19780920|M',
      'OBR|1|LAB-IMU-200|LAB-IMU-200|HBA1C^HbA1c|||20261201093900',
      'OBX|1|NM|HBA1C^HbA1c||7.8|%|4.0-6.0|H|||F|||20261201093955',
      'NTE|1|L|SerialNo:F200-ID-9981; LotNo:HBA2611A',
    ].join('\r');

    const ack = await sendHl7MllpMessage('127.0.0.1', ports.f200, oru);
    assert.match(ack, /MSA\|CA\|F200CTRL99/);

    await waitFor(() => receivedByLis.some((m) => m.sampleId === 'LAB-IMU-200'));
    const msg = receivedByLis.find((m) => m.sampleId === 'LAB-IMU-200');
    assert.ok(msg);
    assert.equal(msg.driver, 'sdbiosensor-f200');
    assert.equal(msg.items[0].lisCode, 'HBA1C');
    assert.equal(msg.items[0].value, '7.8');
    assert.equal(msg.deviceMetadata.serialNo, 'F200-ID-9981');
    assert.equal(msg.deviceMetadata.lotNo, 'HBA2611A');
  });

  it('4. Mindray UA-600T: parses 11-parameter ASCII urine strip block', async () => {
    const block = [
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
    ].join('\r\n');

    await sendMindrayUa600Tcp('127.0.0.1', ports.ua600, block);

    await waitFor(() => receivedByLis.some((m) => m.sampleId === 'LAB-URN-600'));
    const msg = receivedByLis.find((m) => m.sampleId === 'LAB-URN-600');
    assert.ok(msg);
    assert.equal(msg.driver, 'mindray-ua600');
    assert.equal(msg.items.length, 11);
    const pro = msg.items.find((i) => i.rawCode === 'U-PRO');
    assert.ok(pro);
    assert.equal(pro.lisCode, 'U-PROT');
    assert.equal(pro.abnormalFlag, 'A');
    assert.equal(pro.unit, 'mg/dL');

    // Also test Official Chapter 9 Table 9.2 raw TAB-delimited batch (2 back-to-back frames without STX/ETX)
    const batch = buildUa600Table92Frame('URN-T92-A') + buildUa600Table92Frame('URN-T92-B');
    await sendMindrayUa600RawTcp('127.0.0.1', ports.ua600, batch);

    await waitFor(
      () =>
        receivedByLis.some((m) => m.sampleId === 'URN-T92-A') &&
        receivedByLis.some((m) => m.sampleId === 'URN-T92-B')
    );
    const msgA = receivedByLis.find((m) => m.sampleId === 'URN-T92-A');
    const msgB = receivedByLis.find((m) => m.sampleId === 'URN-T92-B');
    assert.equal(msgA?.items.length, 11);
    assert.equal(msgB?.items.length, 11);
    assert.equal(msgA?.items.find((i) => i.rawCode === 'U-KET')?.value, '+- 5');
    assert.equal(msgA?.deviceMetadata.measuredAt, '2026-12-02 09:50:10');
  });

  it('5. Mindray BC-20s/BC-30s: ignores 0x02 heartbeat, answers ORM->ORR, echoes QC ACK, converts g/L & 10*9/L', async () => {
    // 1. Bidirectional ORM^O01 preceded by 0x02 heartbeat
    const orr = await sendMindrayBc20s30sMessage(
      '127.0.0.1',
      ports.bc20s,
      buildSampleMindrayBc20s30sOrm('LAB-BC30-001', '77'),
      { sendHeartbeatBefore: true }
    );
    assert.match(orr, /\|ORR\^O02\|/);
    assert.match(orr, /MSA\|AA\|77/);
    assert.match(orr, /ORC\|AF\|LAB-BC30-001/);
    assert.match(orr, /OBR\|1\|LAB-BC30-001\|\|00001\^Automated Count\^99MRC/);
    assert.match(orr, /RM-3001\^\^\^\^MR/);

    // Heartbeat 0x02 must NOT pollute raw_logs
    const bcRawLogs = app.store.listRawLogs(50, 'mindray-bc20s-30s-1');
    assert.equal(bcRawLogs.some((l) => l.hex_preview === '02'), false);

    // 2. QC ORU^R01 -> ACK must mirror MSH-11 = Q, and QC is NOT forwarded to LIS
    const qcOru = [
      'MSH|^~\\&|Mindray|BC-30s|||20261202102000||ORU^R01|91|Q|2.3.1||||||UNICODE',
      'PID|1||LOT-BC30^^^^MR',
      'OBR|1||QC-BC30-01|00003^LJ QCR^99MRC',
      'OBX|1|NM|6690-2^WBC^LN||7.0|10*9/L||N|||F',
    ].join('\r');
    const qcAck = await sendMindrayBc20s30sMessage('127.0.0.1', ports.bc20s, qcOru);
    assert.match(qcAck, /\|ACK\^R01\|[^|]+\|Q\|2\.3\.1\|\|\|\|\|\|UNICODE/);
    assert.match(qcAck, /MSA\|AA\|91/);

    // 3. Patient ORU^R01 -> ACK MSH-11 = P, converted & forwarded to LIS
    const sampleAck = await sendMindrayBc20s30sMessage(
      '127.0.0.1',
      ports.bc20s,
      buildSampleMindrayBc20s30sOru('LAB-BC30-001', '92')
    );
    assert.match(sampleAck, /\|ACK\^R01\|[^|]+\|P\|2\.3\.1\|\|\|\|\|\|UNICODE/);
    assert.match(sampleAck, /MSA\|AA\|92/);

    await waitFor(() => receivedByLis.some((m) => m.sampleId === 'LAB-BC30-001'));
    await new Promise((r) => setTimeout(r, 120));

    const msg = receivedByLis.find((m) => m.sampleId === 'LAB-BC30-001');
    assert.ok(msg);
    assert.equal(msg.driver, 'mindray-bc20s-30s');
    assert.equal(msg.isQc, false);
    assert.equal(msg.items.find((i) => i.lisCode === 'LEU')?.value, '5200');
    assert.equal(msg.items.find((i) => i.lisCode === 'HB')?.value, '9.6');
    assert.equal(msg.items.find((i) => i.lisCode === 'TROM')?.value, '235000');
    assert.equal(msg.items.find((i) => i.lisCode === 'DIFF-LIM')?.abnormalFlag, 'H~N');
    assert.equal(msg.deviceMetadata.histogramsSkipped, '1');

    // QC was NOT forwarded to LIS
    assert.equal(receivedByLis.some((m) => m.sampleId === 'QC-BC30-01'), false);
  });
});
