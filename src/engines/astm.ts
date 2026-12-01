import net from 'node:net';

export const ASTM_CTRL = {
  STX: 0x02,
  ETX: 0x03,
  EOT: 0x04,
  ENQ: 0x05,
  ACK: 0x06,
  LF: 0x0a,
  CR: 0x0d,
  NAK: 0x15,
  ETB: 0x17,
} as const;

export function calculateAstmChecksum(frameBodyWithoutStx: Buffer): string {
  let sum = 0;
  for (const b of frameBodyWithoutStx) {
    sum = (sum + b) & 0xff;
  }
  return sum.toString(16).toUpperCase().padStart(2, '0');
}

export function buildAstmFrame(frameNumber: number, payload: string, isIntermediate = false): Buffer {
  const fn = String(frameNumber % 8);
  const endByte = isIntermediate ? ASTM_CTRL.ETB : ASTM_CTRL.ETX;
  const body = Buffer.concat([
    Buffer.from(fn, 'ascii'),
    Buffer.from(payload, 'utf8'),
    Buffer.from([endByte]),
  ]);
  const cs = calculateAstmChecksum(body);
  return Buffer.concat([
    Buffer.from([ASTM_CTRL.STX]),
    body,
    Buffer.from(cs, 'ascii'),
    Buffer.from([ASTM_CTRL.CR, ASTM_CTRL.LF]),
  ]);
}

export function buildAstmFramesForRecords(records: string[], maxFrameSize = 230): Buffer[] {
  const frames: Buffer[] = [];
  let frameNo = 1;
  for (const record of records) {
    const withCr = record.endsWith('\r') ? record : `${record}\r`;
    let offset = 0;
    while (offset < withCr.length) {
      const chunk = withCr.slice(offset, offset + maxFrameSize);
      const isIntermediate = offset + maxFrameSize < withCr.length;
      frames.push(buildAstmFrame(frameNo, chunk, isIntermediate));
      frameNo = (frameNo + 1) % 8;
      offset += maxFrameSize;
    }
  }
  return frames;
}

export interface AstmSessionContext {
  sendRecords: (records: string[]) => Promise<void>;
  remoteAddress?: string;
}

export interface AstmEngineOptions {
  instrumentId: string;
  mode: 'tcp-server' | 'tcp-client';
  host: string;
  port: number;
  frameSize?: number;
  ackTimeoutMs?: number;
  onRaw?: (direction: 'IN' | 'OUT', data: Buffer) => void;
  onMessage: (records: string[], rawSession: string, ctx: AstmSessionContext) => Promise<void> | void;
  onStateChange?: (state: 'listening' | 'connected' | 'disconnected' | 'error', detail?: string) => void;
}

interface ParsedFrame {
  valid: boolean;
  frameNumber: number;
  payload: string;
  isIntermediate: boolean;
  bytesConsumed: number;
}

function tryParseFrame(buf: Buffer): ParsedFrame | null {
  const stxIdx = buf.indexOf(ASTM_CTRL.STX);
  if (stxIdx === -1) return null;

  let endIdx = -1;
  let isIntermediate = false;
  for (let i = stxIdx + 1; i < buf.length; i++) {
    if (buf[i] === ASTM_CTRL.ETX || buf[i] === ASTM_CTRL.ETB) {
      endIdx = i;
      isIntermediate = buf[i] === ASTM_CTRL.ETB;
      break;
    }
  }
  if (endIdx === -1) return null;

  // After ETX/ETB we expect 2 checksum chars + CR (+ optional LF, since some instruments like R910 send CR only)
  if (buf.length < endIdx + 4) return null;

  const checksumStr = buf.subarray(endIdx + 1, endIdx + 3).toString('ascii').toUpperCase();
  let consumed = endIdx + 3;
  if (buf[consumed] === ASTM_CTRL.CR) consumed += 1;
  if (consumed < buf.length && buf[consumed] === ASTM_CTRL.LF) consumed += 1;

  const bodyForChecksum = buf.subarray(stxIdx + 1, endIdx + 1);
  const expectedChecksum = calculateAstmChecksum(bodyForChecksum);
  const frameNumber = Number(buf.subarray(stxIdx + 1, stxIdx + 2).toString('ascii'));
  const payload = buf.subarray(stxIdx + 2, endIdx).toString('utf8');

  return {
    valid: checksumStr === expectedChecksum && !Number.isNaN(frameNumber),
    frameNumber,
    payload,
    isIntermediate,
    bytesConsumed: consumed,
  };
}

export class AstmEngine {
  private opts: AstmEngineOptions;
  private server: net.Server | null = null;
  private clientSocket: net.Socket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private activeSockets = new Set<net.Socket>();

  constructor(opts: AstmEngineOptions) {
    this.opts = opts;
  }

  getActiveConnectionCount(): number {
    return this.activeSockets.size;
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.opts.mode === 'tcp-server') {
      await new Promise<void>((resolve, reject) => {
        const server = net.createServer((socket) => this.attachSocket(socket));
        server.on('error', (err) => {
          this.opts.onStateChange?.('error', err.message);
          reject(err);
        });
        server.listen(this.opts.port, this.opts.host, () => {
          this.server = server;
          this.opts.onStateChange?.('listening');
          resolve();
        });
      });
    } else {
      this.connectClient();
    }
  }

  private connectClient(): void {
    if (this.stopped) return;
    const socket = net.createConnection({ host: this.opts.host, port: this.opts.port });
    this.clientSocket = socket;

    socket.on('connect', () => {
      this.opts.onStateChange?.('connected');
    });

    this.attachSocket(socket);

    socket.on('close', () => {
      if (!this.stopped) {
        this.opts.onStateChange?.('disconnected', 'Reconnecting in 5s...');
        this.reconnectTimer = setTimeout(() => this.connectClient(), 5000);
      }
    });
  }

  private attachSocket(socket: net.Socket): void {
    this.activeSockets.add(socket);
    this.opts.onStateChange?.('connected');

    let rxBuffer: Buffer = Buffer.alloc(0);
    let currentRecordChunk = '';
    let sessionRecords: string[] = [];
    let rawSessionChunks: string[] = [];

    // Pending ACK resolver for outbound ASTM transmissions (e.g. R910 Host Query reply)
    let ackWaiter: {
      resolve: (byte: number) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    } | null = null;

    const writeBytes = (buf: Buffer): void => {
      this.opts.onRaw?.('OUT', buf);
      socket.write(buf);
    };

    const waitForAckOrNak = (): Promise<number> => {
      const timeoutMs = this.opts.ackTimeoutMs ?? 15000;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          ackWaiter = null;
          reject(new Error(`ASTM ACK timeout (${timeoutMs}ms)`));
        }, timeoutMs);
        ackWaiter = { resolve, reject, timer };
      });
    };

    const sendRecords = async (records: string[]): Promise<void> => {
      const frames = buildAstmFramesForRecords(records, this.opts.frameSize ?? 230);

      writeBytes(Buffer.from([ASTM_CTRL.ENQ]));
      const enqReply = await waitForAckOrNak();
      if (enqReply !== ASTM_CTRL.ACK) {
        writeBytes(Buffer.from([ASTM_CTRL.EOT]));
        throw new Error(`Instrument menolak ENQ (byte: 0x${enqReply.toString(16)})`);
      }

      for (const frame of frames) {
        let sentOk = false;
        for (let attempt = 1; attempt <= 6; attempt++) {
          writeBytes(frame);
          const reply = await waitForAckOrNak();
          if (reply === ASTM_CTRL.ACK) {
            sentOk = true;
            break;
          }
        }
        if (!sentOk) {
          writeBytes(Buffer.from([ASTM_CTRL.EOT]));
          throw new Error('Gagal kirim ASTM frame setelah 6 percobaan (NAK terus-menerus)');
        }
      }

      writeBytes(Buffer.from([ASTM_CTRL.EOT]));
    };

    const ctx: AstmSessionContext = {
      sendRecords,
      remoteAddress: socket.remoteAddress,
    };

    const flushSession = async (): Promise<void> => {
      if (currentRecordChunk.trim().length > 0) {
        sessionRecords.push(currentRecordChunk);
        currentRecordChunk = '';
      }
      if (sessionRecords.length === 0) return;

      const recordsCopy = sessionRecords
        .flatMap((r) => r.split(/\r\n|\r|\n/))
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const rawSession = rawSessionChunks.join('\n');

      sessionRecords = [];
      rawSessionChunks = [];

      try {
        await this.opts.onMessage(recordsCopy, rawSession, ctx);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.onStateChange?.('error', msg);
      }
    };

    socket.on('data', (chunk: Buffer) => {
      this.opts.onRaw?.('IN', chunk);
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      while (rxBuffer.length > 0) {
        const first = rxBuffer[0];

        // If we are currently sending outbound frames and awaiting ACK/NAK
        if (ackWaiter && (first === ASTM_CTRL.ACK || first === ASTM_CTRL.NAK)) {
          const waiter = ackWaiter;
          ackWaiter = null;
          clearTimeout(waiter.timer);
          rxBuffer = rxBuffer.subarray(1);
          waiter.resolve(first);
          continue;
        }

        if (first === ASTM_CTRL.ENQ) {
          rxBuffer = rxBuffer.subarray(1);
          currentRecordChunk = '';
          sessionRecords = [];
          rawSessionChunks = [];
          writeBytes(Buffer.from([ASTM_CTRL.ACK]));
          continue;
        }

        if (first === ASTM_CTRL.EOT) {
          rxBuffer = rxBuffer.subarray(1);
          void flushSession();
          continue;
        }

        if (first === ASTM_CTRL.STX) {
          const parsed = tryParseFrame(rxBuffer);
          if (!parsed) {
            // Incomplete frame; wait for more TCP bytes
            break;
          }
          rxBuffer = rxBuffer.subarray(parsed.bytesConsumed);
          if (parsed.valid) {
            rawSessionChunks.push(parsed.payload.replace(/\r/g, '<CR>'));
            currentRecordChunk += parsed.payload;
            if (!parsed.isIntermediate) {
              sessionRecords.push(currentRecordChunk);
              currentRecordChunk = '';
            }
            writeBytes(Buffer.from([ASTM_CTRL.ACK]));
          } else {
            writeBytes(Buffer.from([ASTM_CTRL.NAK]));
          }
          continue;
        }

        // Discard stray noise bytes (CR/LF/spaces outside frames)
        rxBuffer = rxBuffer.subarray(1);
      }
    });

    socket.on('error', (err) => {
      this.opts.onStateChange?.('error', err.message);
    });

    socket.on('close', () => {
      this.activeSockets.delete(socket);
      if (ackWaiter) {
        clearTimeout(ackWaiter.timer);
        ackWaiter.reject(new Error('Socket tertutup saat menunggu ACK'));
        ackWaiter = null;
      }
      if (this.activeSockets.size === 0 && this.opts.mode === 'tcp-server' && !this.stopped) {
        this.opts.onStateChange?.('listening');
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const sock of this.activeSockets) {
      sock.destroy();
    }
    this.activeSockets.clear();
    if (this.clientSocket) {
      this.clientSocket.destroy();
      this.clientSocket = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
