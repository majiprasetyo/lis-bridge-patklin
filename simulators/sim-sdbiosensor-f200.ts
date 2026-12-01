import net from 'node:net';
import { MLLP, wrapMllp } from '../src/engines/hl7-mllp.ts';

export async function sendHl7MllpMessage(host: string, port: number, hl7Payload: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let rx: Buffer = Buffer.alloc(0);

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timeout menunggu HL7 ACK dari Bridge'));
    }, 5000);

    socket.on('connect', () => {
      socket.write(wrapMllp(hl7Payload));
    });

    socket.on('data', (chunk: Buffer) => {
      rx = Buffer.concat([rx, chunk]);
      const start = rx.indexOf(MLLP.VT);
      const end = rx.indexOf(Buffer.from([MLLP.FS, MLLP.CR]), start + 1);
      if (start !== -1 && end !== -1) {
        clearTimeout(timer);
        const ack = rx.subarray(start + 1, end).toString('utf8');
        socket.end();
        resolve(ack);
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const isMain = process.argv[1]?.endsWith('sim-sdbiosensor-f200.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 5200);
  const sampleId = process.argv[2] ?? 'LAB-IMU-200';
  const oru = [
    'MSH|^~\\&|STANDARD_F200|PATKLIN|LIS-BRIDGE|PATKLIN|20261201094000||ORU^R01^ORU_R01|F200MSG001|P|2.6',
    'PID|1||RM-2044||WIJAYA^ANDI||19780920|M',
    `OBR|1|${sampleId}|${sampleId}|CRP^C-Reactive Protein|||20261201093900`,
    'OBX|1|NM|CRP^C-Reactive Protein||18.6|mg/L|0.0-5.0|H|||F|||20261201093955',
    'NTE|1|L|SerialNo:F200-ID-9981; LotNo:CRP2611A',
  ].join('\r');

  sendHl7MllpMessage(host, port, oru)
    .then((ack) => {
      console.log(`[SIM SD Biosensor F200] Terkirim (${sampleId}). Balasan ACK:\n${ack}`);
    })
    .catch((err) => {
      console.error('[SIM SD Biosensor F200] Gagal:', err);
      process.exit(1);
    });
}
