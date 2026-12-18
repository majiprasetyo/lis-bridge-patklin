import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { LisBridgeApp } from '../src/bridge.ts';
import {
  buildSdBiosensorF200Ack,
  parseSdBiosensorF200Message,
} from '../src/drivers/sdbiosensor-f200.ts';
import { Hl7MllpEngine, MLLP, parseHl7Message, wrapMllp } from '../src/engines/hl7-mllp.ts';
import type { AppConfig, InstrumentConfig, TestMappingsConfig } from '../src/types.ts';

const INST: InstrumentConfig = {
  id: 'sdbiosensor-f200-1',
  name: 'SD Biosensor STANDARD F200',
  driver: 'sdbiosensor-f200',
  enabled: true,
  transport: 'tcp-server',
  host: '127.0.0.1',
  port: 0,
};

const MAPPINGS: TestMappingsConfig = {
  'sdbiosensor-f200': {
    HBA1C: { lisCode: 'HBA1C', name: 'HbA1c', loinc: '4548-4', targetUnit: '%' },
    '55454-3': { lisCode: 'HBA1C', name: 'HbA1c', loinc: '55454-3', targetUnit: '%' },
    '14957-5': { lisCode: 'MALB', name: 'Mikroalbumin Urin', loinc: '14957-5', targetUnit: 'mg/L' },
    '6557-3': { lisCode: 'STREPA', name: 'Group A Streptococcus', loinc: '6557-3' },
    '72365-0': { lisCode: 'FLU-AB', name: 'Influenza A/B', loinc: '72365-0' },
  },
};

test('SD Biosensor F-Line parses all 5 official PCD-01 guidance samples (Qual, Quant, CWE, QC Qual, QC Quant)', () => {
  // Sample 1 — Qualitative StrepA (OBX-2 & OBX-5 empty, OBX-8 = N -> Negative, PID-5 = ^^^^^^U -> undefined)
  const s1 = parseSdBiosensorF200Message(
    parseHl7Message(
      [
        'MSH|^~\\&|FA20B02VA0234^0000000000000000^EUI-64|sdb|||20180831104332-0500||ORU^R01^ORU_R01|{519a5093-a927-4eff-b906-1468fea313a6}|P|2.6|||AL|NE||UNICODE UTF-8|EN^English^ISO639||IHE_PCD_ORU_R01^IHE PCD^1.3.6.1.4.1.19376.1.6.4.1^ISO',
        'PID|||||^^^^^^U',
        'OBR|1|db524aea-6ed8-4d12-b08d-cf441dd73fb7^FA20B02VA0234^0000000000000000^GUID|db524aea-6ed8-4d12-b08d-cf441dd73fb7^FA20B02VA0234^0000000000000000^GUID|6557-3^Group A Streptococcus^LN|||20180830171701-0500|20180830171701-0500',
        'NTE|1||Device Information,Date of manufacture=20180528,LotNo=141,SerialNo=00000,Kind=FLine23',
        'OBX|1||6557-3^Group A Streptococcus^LN|1.0.0.3||||N|||F|||20180830171701-0500||guest|||20180830171701-0500',
        'NTE|1||Cut Off Index,Value=0.15',
      ].join('\r')
    ),
    INST,
    MAPPINGS
  )!;
  assert.equal(s1.isQc, false);
  assert.equal(s1.patientName, undefined, '^^^^^^U must not produce patientName="U"');
  assert.equal(s1.items[0].lisCode, 'STREPA');
  assert.equal(s1.items[0].value, 'Negative');
  assert.equal(s1.items[0].operatorId, 'guest');
  assert.equal(s1.deviceMetadata.lotNo, '141');
  assert.equal(s1.deviceMetadata.kind, 'FLine23');
  assert.equal(s1.deviceMetadata.manufactureDate, '20180528');
  assert.equal(s1.deviceMetadata.cutOffIndex, '0.15');

  // Sample 2 — Quantitative HbA1c (LOINC 55454-3 -> HBA1C, 9.91 %)
  const s2 = parseSdBiosensorF200Message(
    parseHl7Message(
      [
        'MSH|^~\\&|FA20A01XA0026^70b3d57372300741^EUI-64||||20170201141842-0500||ORU^R01^ORU_R01|{c0e4c073-0829-4716-89a8-c815747989cb}|P|2.6|||AL|NE||UNICODE UTF-8|EN^English^ISO639||IHE_PCD_ORU_R01^IHE PCD^1.3.6.1.4.1.19376.1.6.4.1^ISO',
        'PID|||||^^^^^^U',
        'OBR|1|7ea0b17e-bf40-40e1-9478-7ba78ccfb7a9^FA20A01XA0026^70b3d57372300741^GUID|7ea0b17e-bf40-40e1-9478-7ba78ccfb7a9^FA20A01XA0026^70b3d57372300741^GUID|55454-3^Hemoglobin A1c^LN|||20170130144834-0500|20170130144834-0500',
        'NTE|1||Device Information,Date of manufacture=20160811,LotNo=010,SerialNo=00000,Kind=FLine1',
        'OBX|1|NM|55454-3^Hemoglobin A1c^LN|1.0.0.7|9.91|%^Percent^NGSP|[4.0;15.0]||||F|||20170130144834-0500||guest|||20170130144834-0500',
      ].join('\r')
    ),
    INST,
    MAPPINGS
  )!;
  assert.equal(s2.isQc, false);
  assert.equal(s2.items[0].lisCode, 'HBA1C');
  assert.equal(s2.items[0].value, '9.91');
  assert.equal(s2.items[0].unit, '%');
  assert.equal(s2.items[0].referenceRange, '[4.0;15.0]');

  // Sample 3 — CWE Influenza A/B with PID-3 = 151089 and GUID in OBR-3
  const s3 = parseSdBiosensorF200Message(
    parseHl7Message(
      [
        'MSH|^~\\&|FA20B01AA0265^0000000000000000^EUI-64||||20180123100803-0500||ORU^R01^ORU_R01|{d4acc100-7cdd-45dd-bf26-83045c48fb0d}|P|2.6|||AL|NE||UNICODE UTF-8|EN^English^ISO639||IHE_PCD_ORU_R01^IHE PCD^1.3.6.1.4.1.19376.1.6.4.1^ISO',
        'PID|||151089||^^^^^^U',
        'OBR|1|3a06b5b0-aad6-41ed-971d-75a101613ab0^FA20B01AA0265^0000000000000000^GUID|3a06b5b0-aad6-41ed-971d-75a101613ab0^FA20B01AA0265^0000000000000000^GUID|72365-0^Influenza A/B^LN|||20171204121601-0500|20171204121601-0500',
        'NTE|1||Device Information,Date of manufacture=20170703,LotNo=015,SerialNo=10502,Kind=FLine23',
        'OBX|1|CWE|72365-0^Influenza A/B^LN|1.0.0.2|LA19017-5^Influenza A virus positive^LN||||||F|||20171204121601-0500||guest|||20171204121601-0500',
        'NTE|1||Cut Off Index,Value=238.74',
        'OBX|2|CWE|72365-0^Influenza A/B^LN|1.0.0.2|LA19020-9^Influenza B virus negative^LN||||||F|||20171204121601-0500||guest|||20171204121601-0500',
        'NTE|2||Cut Off Index,Value=0.04',
      ].join('\r')
    ),
    INST,
    MAPPINGS
  )!;
  assert.equal(s3.sampleId, '151089', 'PID-3 preferred over analyzer GUID in OBR-3');
  assert.equal(s3.deviceMetadata.orderGuid, '3a06b5b0-aad6-41ed-971d-75a101613ab0');
  assert.equal(s3.items.length, 2);
  assert.equal(s3.items[0].value, 'Influenza A virus positive');
  assert.equal(s3.items[0].abnormalFlag, 'A');
  assert.equal(s3.items[1].value, 'Influenza B virus negative');
  assert.equal(s3.items[1].abnormalFlag, 'N');

  // Sample 4 — QC Qualitative (no PID, OBX-3 = QC-2, OBX-8 = Pass)
  const s4 = parseSdBiosensorF200Message(
    parseHl7Message(
      [
        'MSH|^~\\&|FA20A01XA0026^70b3d57372300741^EUI-64||||20170201145639-0500||ORU^R01^ORU_R01|{121cd5aa-e5fe-41a0-845f-10c782eeed46}|P|2.6|||AL|NE||UNICODE UTF-8|EN^English^ISO639||IHE_PCD_ORU_R01^IHE PCD^1.3.6.1.4.1.19376.1.6.4.1^ISO',
        'OBR|1|11793836-7f57-4fac-8a46-33839b5c70f3^FA20A01XA0026^70b3d57372300741^GUID|11793836-7f57-4fac-8a46-33839b5c70f3^FA20A01XA0026^70b3d57372300741^GUID|72365-0^Influenza A/B^LN|||20170203174531-0500|20170203174531-0500',
        'NTE|1||Device Information,Date of manufacture=20161026,LotNo=001,SerialNo=00039,Kind=FLine23',
        'OBX|1|ST|QC-2^Influenza A/B Control Set Negative^SDB|1.0.0.2|Negative|||Pass|||F|||20170203174531-0500||guest|||20170203174531-0500',
        'NTE|1||Cut Off Index,Value=0.00',
      ].join('\r')
    ),
    INST,
    MAPPINGS
  )!;
  assert.equal(s4.isQc, true);
  assert.equal(s4.sampleId, 'QC-QC-2');

  // Sample 5 — QC Quantitative (u-Albumin, OBX-3 = QC-8, OBX-8 = Pass)
  const s5 = parseSdBiosensorF200Message(
    parseHl7Message(
      [
        'MSH|^~\\&|FA20A03AA0155^70b3d57372300be7^EUI-64||||20170201142811-0500||ORU^R01^ORU_R01|{b65ba417-2f2f-4390-838f-9710b291dc8a}|P|2.6|||AL|NE||UNICODE UTF-8|EN^English^ISO639||IHE_PCD_ORU_R01^IHE PCD^1.3.6.1.4.1.19376.1.6.4.1^ISO',
        'OBR|1|9a3b0abe-5d4d-4154-a3a1-92fb0aa88829^FA20A03AA0155^70b3d57372300be7^GUID|9a3b0abe-5d4d-4154-a3a1-92fb0aa88829^FA20A03AA0155^70b3d57372300be7^GUID|14957-5^Microalbumin^LN|||20170512090145-0500|20170512090145-0500',
        'NTE|1||Device Information,Date of manufacture=20161215,LotNo=011,SerialNo=00000,Kind=FLine1',
        'OBX|1|NM|QC-8^Microalbumin^SDB|1.0.0.8|145.8|mg/L^milligram per liter^UCUM|[123.0;222.0]|Pass|||F|||20170512090145-0500||01|||20170512090145-0500',
      ].join('\r')
    ),
    INST,
    MAPPINGS
  )!;
  assert.equal(s5.isQc, true);
  assert.equal(s5.items[0].value, '145.8');
  assert.equal(s5.items[0].unit, 'mg/L');
});

test('Hl7MllpEngine gracefulCloseAfterAck handles F200/F2400 shutdown(SD_SEND) and replies MSA|CA before FIN', async () => {
  const port = 15201;
  const engine = new Hl7MllpEngine({
    instrumentId: INST.id,
    mode: 'tcp-server',
    host: '127.0.0.1',
    port,
    gracefulCloseAfterAck: true,
    onMessage: async (hl7) => {
      // Simulate async DB write before replying ACK
      await new Promise((r) => setTimeout(r, 40));
      return buildSdBiosensorF200Ack(hl7, 'CA', 'LIS-BRIDGE', 'PATKLIN');
    },
  });
  await engine.start();

  try {
    const msg = [
      'MSH|^~\\&|FA20A01XA0026^70b3d57372300741^EUI-64||||20170201141842-0500||ORU^R01^ORU_R01|{c0e4c073-0829-4716-89a8-c815747989cb}|P|2.6|||AL|NE||UNICODE UTF-8',
      'PID|||151089||^^^^^^U',
      'OBR|1|7ea0b17e-bf40-40e1-9478-7ba78ccfb7a9^FA20A01XA0026^GUID|7ea0b17e-bf40-40e1-9478-7ba78ccfb7a9^FA20A01XA0026^GUID|55454-3^Hemoglobin A1c^LN',
      'OBX|1|NM|55454-3^Hemoglobin A1c^LN|1.0.0.7|9.91|%^Percent^NGSP|[4.0;15.0]||||F',
    ].join('\r');

    // Replicate exact F200/F2400 C pseudo-code: send() -> shutdown(SD_SEND) -> recv() until server FIN!
    const ackPayload = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(wrapMllp(msg));
        client.end(); // shutdown(s, SD_SEND) immediately!
      });
      client.on('data', (c) => chunks.push(c));
      client.on('end', () => {
        const raw = Buffer.concat(chunks);
        const s = raw.indexOf(MLLP.VT);
        const e = raw.indexOf(Buffer.from([MLLP.FS, MLLP.CR]));
        resolve(s >= 0 && e > s ? raw.subarray(s + 1, e).toString('utf8') : '');
      });
      client.on('error', reject);
    });

    assert.ok(ackPayload.includes('ACK^R01^ACK'), 'Must reply ACK^R01^ACK');
    assert.ok(
      ackPayload.includes('MSA|CA|{c0e4c073-0829-4716-89a8-c815747989cb}'),
      'Must reply Commit Accept CA echoing MSH-10 even after client half-closed socket'
    );
  } finally {
    await engine.stop();
  }
});

test('LisBridgeApp shares one TCP port across 3 SD Biosensor F200 devices and routes by remoteIp/deviceSerial', async () => {
  const port = 15298;
  const cfg: AppConfig = {
    lis: {
      mode: 'generic',
      resultEndpointUrl: 'http://127.0.0.1:1/unused',
      orderQueryEndpointUrl: '',
      apiKey: '',
      timeoutMs: 1000,
      retryIntervalMs: 60000,
      maxRetries: 1,
      forwardQcResults: false,
    },
    web: { host: '127.0.0.1', port: 0 },
    instruments: [
      {
        id: 'sdbiosensor-f200-1',
        name: 'SD Biosensor F200 #1',
        driver: 'sdbiosensor-f200',
        enabled: true,
        transport: 'tcp-server',
        host: '127.0.0.1',
        port,
        options: { remoteIp: '192.168.10.50', deviceSerial: 'FA20FAITG1344' },
      },
      {
        id: 'sdbiosensor-f200-2',
        name: 'SD Biosensor F200 #2',
        driver: 'sdbiosensor-f200',
        enabled: true,
        transport: 'tcp-server',
        host: '127.0.0.1',
        port,
        options: { remoteIp: '192.168.10.51', deviceSerial: 'FA20FBITG9891' },
      },
      {
        id: 'sdbiosensor-f200-3',
        name: 'SD Biosensor F200 #3',
        driver: 'sdbiosensor-f200',
        enabled: true,
        transport: 'tcp-server',
        host: '127.0.0.1',
        port,
        options: { remoteIp: '192.168.10.52', deviceSerial: 'FA20FBITG9327' },
      },
    ],
  };

  const app = new LisBridgeApp(cfg, MAPPINGS, ':memory:');
  await app.start();

  const sendMsg = (sendingApp: string, ctrlId: string, sampleId: string) =>
    new Promise<string>((resolve, reject) => {
      const msg = [
        `MSH|^~\\&|${sendingApp}||||20261218100000+0700||ORU^R01^ORU_R01|${ctrlId}|P|2.6|||AL|NE||UNICODE UTF-8`,
        `PID|||${sampleId}||^^^^^^U`,
        `OBR|1|guid-${ctrlId}^${sendingApp}^GUID|guid-${ctrlId}^${sendingApp}^GUID|55454-3^Hemoglobin A1c^LN`,
        `OBX|1|NM|55454-3^Hemoglobin A1c^LN|1.0.0.7|6.4|%^Percent^NGSP|[4.0;15.0]||||F`,
      ].join('\r');
      const chunks: Buffer[] = [];
      const client = net.createConnection({ host: '127.0.0.1', port }, () => {
        client.write(wrapMllp(msg));
        client.end();
      });
      client.on('data', (c) => chunks.push(c));
      client.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      client.on('error', reject);
    });

  try {
    const statusesBefore = app.getStatuses();
    assert.equal(statusesBefore.length, 3);
    assert.ok(statusesBefore[0].endpoint.includes('192.168.10.50'));
    assert.ok(statusesBefore[1].endpoint.includes('192.168.10.51'));
    assert.ok(statusesBefore[2].endpoint.includes('192.168.10.52'));

    const ack2 = await sendMsg('FA20FBITG9891^c430ca1477650000^EUI-64', '{m-2}', 'PASIEN-F2');
    const ack3 = await sendMsg('FA20FBITG9327^c430ca1474d90000^EUI-64', '{m-3}', 'PASIEN-F3');
    assert.ok(ack2.includes('MSA|CA|{m-2}'));
    assert.ok(ack3.includes('MSA|CA|{m-3}'));

    const statusesAfter = app.getStatuses();
    assert.equal(statusesAfter.find((s) => s.id === 'sdbiosensor-f200-1')?.messagesReceived, 0);
    assert.equal(statusesAfter.find((s) => s.id === 'sdbiosensor-f200-2')?.messagesReceived, 1);
    assert.equal(statusesAfter.find((s) => s.id === 'sdbiosensor-f200-3')?.messagesReceived, 1);

    const stored = app.store.listResults(10);
    assert.equal(stored.find((r) => r.sample_id === 'PASIEN-F2')?.instrument_id, 'sdbiosensor-f200-2');
    assert.equal(stored.find((r) => r.sample_id === 'PASIEN-F3')?.instrument_id, 'sdbiosensor-f200-3');
  } finally {
    await app.stop();
  }
});
