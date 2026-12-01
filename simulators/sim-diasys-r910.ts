import net from 'node:net';
import { ASTM_CTRL, buildAstmFramesForRecords } from '../src/engines/astm.ts';

/**
 * Simulates DiaSys respons 910 Bidirectional IDEE Host Query:
 * Sends Q|1|^<sampleId>||||||||||O, waits for EOT, then receives LIS order reply (H/P/O/L) over the same TCP socket.
 */
export async function runDiasysR910IdeeQuery(
  host: string,
  port: number,
  sampleId: string
): Promise<string[]> {
  const queryRecords = [
    'H|\\^&|||DiasysTech^R910^280001|||||||P|E1394-97|20261201091723',
    `Q|1|^${sampleId}||||||||||O`,
    'L|1|N',
  ];
  const frames = buildAstmFramesForRecords(queryRecords, 230);

  return new Promise<string[]>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let phase: 'sending-query' | 'waiting-reply' = 'sending-query';
    let step = -1;
    let rxBuffer: Buffer = Buffer.alloc(0);
    const receivedRecords: string[] = [];

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Timeout menunggu balasan IDEE Order dari Bridge'));
    }, 8000);

    socket.on('connect', () => {
      socket.write(Buffer.from([ASTM_CTRL.ENQ]));
    });

    socket.on('data', (chunk: Buffer) => {
      if (phase === 'sending-query') {
        for (const b of chunk) {
          if (b === ASTM_CTRL.ACK) {
            step += 1;
            if (step < frames.length) {
              socket.write(frames[step]);
            } else {
              socket.write(Buffer.from([ASTM_CTRL.EOT]));
              phase = 'waiting-reply';
            }
          }
        }
        return;
      }

      rxBuffer = Buffer.concat([rxBuffer, chunk]);
      while (rxBuffer.length > 0) {
        const first = rxBuffer[0];
        if (first === ASTM_CTRL.ENQ) {
          rxBuffer = rxBuffer.subarray(1);
          socket.write(Buffer.from([ASTM_CTRL.ACK]));
          continue;
        }
        if (first === ASTM_CTRL.EOT) {
          rxBuffer = rxBuffer.subarray(1);
          clearTimeout(timer);
          socket.end();
          resolve(receivedRecords);
          return;
        }
        if (first === ASTM_CTRL.STX) {
          const etx = rxBuffer.indexOf(ASTM_CTRL.ETX);
          if (etx === -1 || rxBuffer.length < etx + 4) break;
          const payload = rxBuffer.subarray(2, etx).toString('utf8').trim();
          receivedRecords.push(payload);
          let nextIdx = etx + 3;
          if (rxBuffer[nextIdx] === ASTM_CTRL.CR) nextIdx += 1;
          if (nextIdx < rxBuffer.length && rxBuffer[nextIdx] === ASTM_CTRL.LF) nextIdx += 1;
          rxBuffer = rxBuffer.subarray(nextIdx);
          socket.write(Buffer.from([ASTM_CTRL.ACK]));
          continue;
        }
        rxBuffer = rxBuffer.subarray(1);
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const isMain = process.argv[1]?.endsWith('sim-diasys-r910.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 6669);
  const sampleId = process.argv[2] ?? '0042250371';

  (async () => {
    console.log(`[SIM DiaSys R910] Mengirim IDEE Host Query untuk barcode ${sampleId}...`);
    const reply = await runDiasysR910IdeeQuery(host, port, sampleId);
    console.log('[SIM DiaSys R910] Balasan Order dari LIS Bridge:\n' + reply.join('\n'));

    const { sendAstmSession } = await import('./sim-sysmex-xn330.ts');
    const resultRecords = [
      'H|\\^&|||DiasysTech^R910^280001|||||LIS-PATKLIN||P|E1394-97|20261201092500',
      'P|1||RM-1168||SARI^DEWI||19900311|F',
      `O|1|${sampleId}||^^^GLU\\^^^CRE|R||||||||||S||||||||||F`,
      'R|1|^^^GLU|215.4|mg/dL||>||F||5||202612010924',
      'R|2|^^^CRE|0.92|mg/dL||||F||5||202612010924',
      'C|1|I|OK|I',
      'L|1|N',
    ];
    await sendAstmSession(host, port, resultRecords);
    console.log(`[SIM DiaSys R910] Berhasil kirim hasil kimia untuk ${sampleId}`);
  })().catch((err) => {
    console.error('[SIM DiaSys R910] Gagal:', err);
    process.exit(1);
  });
}
