import net from 'node:net';
import { MLLP, wrapMllp } from '../src/engines/hl7-mllp.ts';

export async function sendMindrayBc20s30sMessage(
  host: string,
  port: number,
  hl7Payload: string,
  options?: { sendHeartbeatBefore?: boolean }
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let rx: Buffer = Buffer.alloc(0);

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timeout menunggu balasan HL7 (ACK/ORR) dari Bridge'));
    }, 5000);

    socket.on('connect', () => {
      if (options?.sendHeartbeatBefore) {
        socket.write(Buffer.from([MLLP.HEARTBEAT_STX]));
        setTimeout(() => {
          socket.write(wrapMllp(hl7Payload));
        }, 60);
      } else {
        socket.write(wrapMllp(hl7Payload));
      }
    });

    socket.on('data', (chunk: Buffer) => {
      rx = Buffer.concat([rx, chunk]);
      const start = rx.indexOf(MLLP.VT);
      const end = rx.indexOf(Buffer.from([MLLP.FS, MLLP.CR]), start + 1);
      if (start !== -1 && end !== -1) {
        clearTimeout(timer);
        const reply = rx.subarray(start + 1, end).toString('utf8');
        socket.end();
        resolve(reply);
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

export function buildSampleMindrayBc20s30sOrm(sampleId: string, controlId = '60'): string {
  return [
    `MSH|^~\\&|Mindray|BC-30s|||20261202101500||ORM^O01|${controlId}|P|2.3.1||||||UNICODE`,
    `ORC|RF||${sampleId}||IP`,
  ].join('\r');
}

export function buildSampleMindrayBc20s30sOru(sampleId: string, controlId = '1'): string {
  return [
    `MSH|^~\\&|Mindray|BC-30s|||20261202101704||ORU^R01|${controlId}|P|2.3.1||||||UNICODE`,
    'PID|1||RM-3001^^^^MR||^BUDI SANTOSO||19820123000000|Male',
    'PV1|1|RawatJalan|POLI^^',
    `OBR|1||${sampleId}|00001^Automated Count^99MRC||20261202101300|20261202101635|||ANALIS1||||20261202101200||||||||||HM||||||||OP01`,
    'OBX|1|IS|08001^Take Mode^99MRC||O||||||F',
    'OBX|2|IS|08002^Blood Mode^99MRC||W||||||F',
    'OBX|3|IS|01002^Ref Group^99MRC||Adult Male||||||F',
    'OBX|4|NM|30525-0^Age^LN||44|yr|||||F',
    'OBX|5|ST|01001^Remark^99MRC||Sampel hemolisis ringan||||||F',
    'OBX|6|NM|6690-2^WBC^LN||5.2|10*9/L|4.0-10.0|N|||F',
    'OBX|7|NM|731-0^LYM#^LN||2.2|10*9/L|0.8-4.0|N|||F',
    'OBX|8|NM|736-9^LYM%^LN||42.4|%|20.0-40.0|H~N|||F',
    'OBX|9|NM|789-8^RBC^LN||3.03|10*12/L|4.00-5.50|L~N|||F',
    'OBX|10|NM|718-7^HGB^LN||96|g/L|120-160|L~N|||F',
    'OBX|11|NM|787-2^MCV^LN||96.1|fL|80.0-100.0|N|||F',
    'OBX|12|NM|785-6^MCH^LN||31.7|pg|27.0-34.0|N|||F',
    'OBX|13|NM|786-4^MCHC^LN||330|g/L|320-360|N|||F',
    'OBX|14|NM|4544-3^HCT^LN||29.1|%|40.0-54.0|L~N|||F',
    'OBX|15|NM|777-3^PLT^LN||235|10*9/L|100-300|N|||F',
    'OBX|16|NM|10029^ MID %^99MRC||12.5|%|3.0-15.0|N|||F',
    'OBX|17|NM|10030^GRAN%^99MRC||45.1|%|50.0-70.0|L~N|||F',
    'OBX|18|IS|12014^Anemia^99MRC||T||||||F',
    'OBX|19|IS|12018^Thrombopenia^99MRC||F||||||F',
    'OBX|20|NM|15004^WBC Histogram. Meta Length^99MRC||1||||||F',
    'OBX|21|ED|15000^WBC Histogram. Binary^99MRC||^Application^Octer-stream^Base64^AAAAAAABAwkVKUZjdn59d21g||||||F',
  ].join('\r');
}

const isMain = process.argv[1]?.endsWith('sim-mindray-bc20s-30s.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 5150);
  const sampleId = process.argv[2] ?? 'LAB-BC30-001';

  (async () => {
    console.log(`[SIM Mindray BC-20s/30s] 1) Mengirim heartbeat 0x02 + ORM^O01 worklist query (${sampleId})...`);
    const orr = await sendMindrayBc20s30sMessage(host, port, buildSampleMindrayBc20s30sOrm(sampleId), {
      sendHeartbeatBefore: true,
    });
    console.log(`[SIM Mindray BC-20s/30s] Balasan ORR^O02:\n${orr}\n`);

    console.log(`[SIM Mindray BC-20s/30s] 2) Mengirim ORU^R01 hasil hematologi (${sampleId})...`);
    const ack = await sendMindrayBc20s30sMessage(host, port, buildSampleMindrayBc20s30sOru(sampleId));
    console.log(`[SIM Mindray BC-20s/30s] Balasan ACK^R01:\n${ack}`);
  })().catch((err) => {
    console.error('[SIM Mindray BC-20s/30s] Gagal:', err);
    process.exit(1);
  });
}
