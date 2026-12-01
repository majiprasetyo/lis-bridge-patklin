import net from 'node:net';

export async function sendMindrayUa600Tcp(host: string, port: number, asciiBlock: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.on('connect', () => {
      const payload = Buffer.concat([
        Buffer.from([0x02]),
        Buffer.from(asciiBlock, 'utf8'),
        Buffer.from([0x03]),
      ]);
      socket.write(payload, () => {
        socket.end();
        resolve();
      });
    });
    socket.on('error', reject);
  });
}

const isMain = process.argv[1]?.endsWith('sim-mindray-ua600.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 5300);
  const sampleId = process.argv[2] ?? 'LAB-URN-600';
  const block = [
    'Date: 2026-12-01 09:50:10',
    `NO.   ${sampleId}`,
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

  sendMindrayUa600Tcp(host, port, block)
    .then(() => console.log(`[SIM Mindray UA-600T] Berhasil kirim hasil urin ${sampleId} ke ${host}:${port}`))
    .catch((err) => {
      console.error('[SIM Mindray UA-600T] Gagal:', err);
      process.exit(1);
    });
}
