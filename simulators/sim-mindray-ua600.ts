import net from 'node:net';

/**
 * Sends raw ASCII stream (Official Mindray UA-600/600T Chapter 9 Table 9.2 format — NO STX/ETX).
 */
export async function sendMindrayUa600RawTcp(host: string, port: number, rawAscii: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.on('connect', () => {
      socket.write(Buffer.from(rawAscii, 'utf8'), () => {
        socket.end();
        resolve();
      });
    });
    socket.on('error', reject);
  });
}

/**
 * Sends STX...ETX framed ASCII block (legacy print-block variant).
 */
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

/**
 * Builds an exact Mindray UA-600 / UA-600T Chapter 9 Table 9.2 TAB-delimited frame:
 * Line 1: Date (20XX-XX-XX)
 * Line 2: Time (XX:XX:XX)
 * Line 3: Sample ID (XXX)
 * Line 4: Blank line
 * Line 5..15: <Name>\t<Result> ("+-" for "±", "u" for "µ")
 * End: Blank CRLF line
 */
export function buildUa600Table92Frame(sampleId: string): string {
  return (
    [
      '2026-12-02',
      '09:50:10',
      sampleId,
      '',
      'UBG\tNormal 3.2 umol/L',
      'BIL\tNeg',
      '*KET\t+- 5 mg/dL',
      'BLD\tNeg',
      '*PRO\t+2 100 mg/dL',
      'NIT\tNeg',
      '*LEU\t+1 70 Leu/uL',
      'GLU\tNeg',
      'SG\t1.020',
      'pH\t6.0',
      'VC\tNeg',
    ].join('\r\n') + '\r\n\r\n'
  );
}

const isMain = process.argv[1]?.endsWith('sim-mindray-ua600.ts');
if (isMain) {
  const host = process.env.SIM_HOST ?? '127.0.0.1';
  const port = Number(process.env.SIM_PORT ?? 5300);
  const sampleId = process.argv[2] ?? 'LAB-URN-600';
  const frame = buildUa600Table92Frame(sampleId);

  sendMindrayUa600RawTcp(host, port, frame)
    .then(() =>
      console.log(`[SIM Mindray UA-600T] Berhasil kirim frame Tabel 9.2 (TAB-delimited) ${sampleId} ke ${host}:${port}`)
    )
    .catch((err) => {
      console.error('[SIM Mindray UA-600T] Gagal:', err);
      process.exit(1);
    });
}
