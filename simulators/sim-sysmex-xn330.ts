import net from 'node:net';
import { ASTM_CTRL, buildAstmFramesForRecords } from '../src/engines/astm.ts';

export async function sendAstmSession(host: string, port: number, records: string[]): Promise<void> {
  const frames = buildAstmFramesForRecords(records, 230);
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let step = -1; // -1: sent ENQ, 0..frames.length-1: sending frames

    socket.on('connect', () => {
      socket.write(Buffer.from([ASTM_CTRL.ENQ]));
    });

    socket.on('data', (chunk) => {
      for (const byte of chunk) {
        if (byte === ASTM_CTRL.ACK) {
          step += 1;
          if (step < frames.length) {
            socket.write(frames[step]);
          } else {
            socket.write(Buffer.from([ASTM_CTRL.EOT]));
            socket.end();
            resolve();
            return;
          }
        } else if (byte === ASTM_CTRL.NAK) {
          socket.destroy();
          reject(new Error('Bridge membalas NAK'));
          return;
        }
      }
    });

    socket.on('error', reject);
  });
}

const isMain = process.argv[1]?.endsWith('sim-sysmex-xn330.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 5100);
  const sampleId = process.argv[2] ?? 'LAB-HEM-001';
  const records = [
    'H|\\^&|||XN-330^00-22^12345|||||||P|E1394-97|20261201083000',
    'P|1||RM-1001||SANTOSO^BUDI||19850412|M',
    `O|1||^^${sampleId}^M|^^^^WBC\\^^^^RBC\\^^^^HGB\\^^^^PLT|R|20261201082500|||||N`,
    'R|1|^^^^WBC^1|8.45|10*3/uL|4.0-10.0|N||F||||20261201082900',
    'R|2|^^^^RBC^1|4.92|10*6/uL|4.5-5.9|N||F||||20261201082900',
    'R|3|^^^^HGB^1|14.8|g/dL|13.0-17.5|N||F||||20261201082900',
    'R|4|^^^^PLT^1|120|10*3/uL|150-450|L||F||||20261201082900',
    'R|5|^^^^IG%^1|0.4|%|0.0-0.6|N||F||||20261201082900',
    'C|1|I|Thrombocytopenia suspected|I',
    'L|1|N',
  ];

  sendAstmSession(host, port, records)
    .then(() => console.log(`[SIM Sysmex XN-330] Berhasil kirim sampel ${sampleId} ke ${host}:${port}`))
    .catch((err) => {
      console.error('[SIM Sysmex XN-330] Gagal:', err);
      process.exit(1);
    });
}
