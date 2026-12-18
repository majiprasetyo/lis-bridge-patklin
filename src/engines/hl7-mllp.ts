import net from 'node:net';

export const MLLP = {
  VT: 0x0b, // Start block
  FS: 0x1c, // End block byte 1
  CR: 0x0d, // End block byte 2
  HEARTBEAT_STX: 0x02, // Mindray BC-20s/30s 3-second heartbeat byte
} as const;

export interface Hl7Segment {
  name: string;
  fields: string[];
}

export interface ParsedHl7Message {
  raw: string;
  fieldSep: string;
  encodingChars: string;
  segments: Hl7Segment[];
  messageControlId: string;
  messageType: string;
  processingId: string;
  sendingApp: string;
  sendingFacility: string;
  version: string;
  characterSet: string;
}

export function parseHl7Message(rawMessage: string): ParsedHl7Message {
  const normalized = rawMessage.replace(/\r\n/g, '\r').replace(/\n/g, '\r').trim();
  const lines = normalized.split('\r').filter((l) => l.length > 0);
  const mshLine = lines.find((l) => l.startsWith('MSH'));
  const fieldSep = mshLine ? mshLine[3] : '|';

  const segments: Hl7Segment[] = lines.map((line) => {
    const parts = line.split(fieldSep);
    const name = parts[0];
    if (name === 'MSH') {
      // HL7 convention: MSH-1 is fieldSep itself, MSH-2 is encodingChars
      return { name, fields: [name, fieldSep, ...parts.slice(1)] };
    }
    return { name, fields: parts };
  });

  const msh = segments.find((s) => s.name === 'MSH');
  return {
    raw: normalized,
    fieldSep,
    encodingChars: msh?.fields[2] ?? '^~\\&',
    segments,
    sendingApp: msh?.fields[3] ?? '',
    sendingFacility: msh?.fields[4] ?? '',
    messageType: msh?.fields[9] ?? '',
    messageControlId: msh?.fields[10] ?? String(Date.now()),
    processingId: msh?.fields[11] ?? 'P',
    version: msh?.fields[12] ?? '2.6',
    characterSet: msh?.fields[18] ?? '',
  };
}

export function buildHl7Ack(
  incoming: ParsedHl7Message,
  ackCode: 'AA' | 'AE' | 'AR' = 'AA',
  textMessage = 'OK',
  receivingApp = 'LIS-BRIDGE',
  receivingFacility = 'PATKLIN'
): string {
  const now = new Date();
  const ts = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('');

  const is231 = (incoming.version ?? '').startsWith('2.3');
  const mshFields = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    receivingApp,
    receivingFacility,
    incoming.sendingApp || '',
    incoming.sendingFacility || '',
    ts,
    '',
    is231 ? 'ACK^R01' : 'ACK^R01^ACK',
    `ACK${ts}`,
    incoming.processingId || 'P', // Mindray BC-20s/30s requires 'Q' mirrored for QC ACK!
    incoming.version || '2.6',
  ];
  if (incoming.characterSet) {
    while (mshFields.length < 17) mshFields.push('');
    mshFields.push(incoming.characterSet);
  }

  const msa = is231
    ? ['MSA', ackCode, incoming.messageControlId].join('|')
    : ['MSA', ackCode, incoming.messageControlId, textMessage].join('|');
  return `${mshFields.join('|')}\r${msa}\r`;
}

export function wrapMllp(hl7Message: string): Buffer {
  return Buffer.concat([
    Buffer.from([MLLP.VT]),
    Buffer.from(hl7Message, 'utf8'),
    Buffer.from([MLLP.FS, MLLP.CR]),
  ]);
}

function normalizeRemoteIp(addr?: string): string {
  if (!addr) return '';
  return addr.startsWith('::ffff:') ? addr.slice(7) : addr;
}

export interface Hl7MllpEngineOptions {
  instrumentId: string;
  mode?: 'tcp-server' | 'tcp-client';
  host: string;
  port: number;
  reconnectIntervalMs?: number;
  receivingApp?: string;
  receivingFacility?: string;
  ignoreHeartbeatByte?: boolean;
  /**
   * Required by SD Biosensor F200 / F2400 (IHE PCD-01):
   * Analyzer calls shutdown(SD_SEND) immediately after transmitting the MLLP frame,
   * then waits on recv() until the server sends ACK and closes (FIN) its write side.
   */
  gracefulCloseAfterAck?: boolean;
  onRaw?: (direction: 'IN' | 'OUT', data: Buffer, remoteIp?: string) => void;
  /**
   * Optional return value:
   * - `string`: wrapped in MLLP and sent instead of the default ACK^R01 (e.g. ORR^O02 or custom ACK).
   * - `string[]`: each HL7 message is wrapped in MLLP and sent in order (e.g. [QCK^Q02, DSR^Q03]).
   * - `null`: send NO reply (e.g. when receiving ACK^Q03 from the analyzer).
   * - `undefined`: send the default ACK^R01.
   */
  onMessage: (
    msg: ParsedHl7Message,
    remoteIp?: string
  ) => Promise<string | string[] | null | void> | string | string[] | null | void;
  onStateChange?: (state: 'listening' | 'connected' | 'disconnected' | 'error', detail?: string) => void;
  onClientChange?: (event: 'connect' | 'disconnect', remoteIp: string) => void;
}

export class Hl7MllpEngine {
  private opts: Hl7MllpEngineOptions;
  private server: net.Server | null = null;
  private clientSocket: net.Socket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private activeSockets = new Set<net.Socket>();
  private activeSocketsByIp = new Map<string, number>();
  private stopped = false;

  constructor(opts: Hl7MllpEngineOptions) {
    this.opts = opts;
  }

  getActiveConnectionCount(): number {
    return this.activeSockets.size;
  }

  getActiveConnectionCountForIp(ip: string): number {
    return this.activeSocketsByIp.get(normalizeRemoteIp(ip)) ?? 0;
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.opts.mode === 'tcp-client') {
      this.opts.onStateChange?.('disconnected', `Menghubungi ${this.opts.host}:${this.opts.port}...`);
      this.connectClient();
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const server = net.createServer(
        { allowHalfOpen: Boolean(this.opts.gracefulCloseAfterAck) },
        (socket) => this.handleConnection(socket)
      );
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
  }

  private connectClient(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const socket = net.createConnection({ host: this.opts.host, port: this.opts.port });
    this.clientSocket = socket;

    socket.on('connect', () => {
      if (this.stopped) {
        socket.destroy();
        return;
      }
      this.handleConnection(socket);
    });

    socket.on('error', (err) => {
      if (!this.stopped) {
        this.opts.onStateChange?.('disconnected', `${this.opts.host}:${this.opts.port} (${err.message})`);
      }
    });

    socket.on('close', () => {
      if (this.clientSocket === socket) {
        this.clientSocket = null;
      }
      if (!this.stopped) {
        const delay = Math.max(1000, this.opts.reconnectIntervalMs ?? 5000);
        this.reconnectTimer = setTimeout(() => this.connectClient(), delay);
      }
    });
  }

  private handleConnection(socket: net.Socket): void {
    socket.setKeepAlive(true, 10000);
    const remoteIp = normalizeRemoteIp(socket.remoteAddress);
    this.activeSockets.add(socket);
    if (remoteIp) {
      this.activeSocketsByIp.set(remoteIp, (this.activeSocketsByIp.get(remoteIp) ?? 0) + 1);
      this.opts.onClientChange?.('connect', remoteIp);
    }
    this.opts.onStateChange?.('connected');

    let rxBuffer: Buffer = Buffer.alloc(0);
    let clientHalfClosed = false;
    let pendingTasks = 0;

    const maybeGracefulEnd = () => {
      if (this.opts.gracefulCloseAfterAck && clientHalfClosed && pendingTasks === 0 && !socket.writableEnded) {
        socket.end();
      }
    };

    socket.on('end', () => {
      clientHalfClosed = true;
      maybeGracefulEnd();
    });

    socket.on('data', (chunk: Buffer) => {
      // Silently ignore standalone 0x02 heartbeat bytes (Mindray BC-20s/30s sends 0x02 every 3s)
      if (
        this.opts.ignoreHeartbeatByte !== false &&
        rxBuffer.length === 0 &&
        chunk.length > 0 &&
        chunk.every((b) => b === MLLP.HEARTBEAT_STX)
      ) {
        return;
      }

      this.opts.onRaw?.('IN', chunk, remoteIp);
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      while (true) {
        const startIdx = rxBuffer.indexOf(MLLP.VT);
        if (startIdx === -1) {
          rxBuffer = Buffer.alloc(0);
          break;
        }
        const endMarker = Buffer.from([MLLP.FS, MLLP.CR]);
        const endIdx = rxBuffer.indexOf(endMarker, startIdx + 1);
        if (endIdx === -1) {
          break;
        }

        const rawMsg = rxBuffer.subarray(startIdx + 1, endIdx).toString('utf8');
        rxBuffer = rxBuffer.subarray(endIdx + 2);

        pendingTasks += 1;
        void this.processMessage(socket, rawMsg, remoteIp).finally(() => {
          pendingTasks -= 1;
          maybeGracefulEnd();
        });
      }
    });

    socket.on('error', (err) => {
      this.opts.onStateChange?.('error', err.message);
    });

    socket.on('close', () => {
      this.activeSockets.delete(socket);
      if (remoteIp) {
        const nextCount = Math.max(0, (this.activeSocketsByIp.get(remoteIp) ?? 1) - 1);
        if (nextCount === 0) {
          this.activeSocketsByIp.delete(remoteIp);
        } else {
          this.activeSocketsByIp.set(remoteIp, nextCount);
        }
        this.opts.onClientChange?.('disconnect', remoteIp);
      }
      if (this.activeSockets.size === 0 && !this.stopped) {
        this.opts.onStateChange?.(this.opts.mode === 'tcp-client' ? 'disconnected' : 'listening');
      }
    });
  }

  private async processMessage(socket: net.Socket, rawMsg: string, remoteIp: string): Promise<void> {
    const parsed = parseHl7Message(rawMsg);
    try {
      const customReply = await this.opts.onMessage(parsed, remoteIp);
      if (customReply === null) {
        return;
      }
      let replies: string[];
      if (Array.isArray(customReply)) {
        replies = customReply.filter((r) => typeof r === 'string' && r.trim().length > 0);
      } else if (typeof customReply === 'string' && customReply.trim().length > 0) {
        replies = [customReply];
      } else {
        replies = [
          buildHl7Ack(
            parsed,
            'AA',
            'Message Accepted',
            this.opts.receivingApp,
            this.opts.receivingFacility
          ),
        ];
      }
      for (const replyText of replies) {
        const framed = wrapMllp(replyText);
        this.opts.onRaw?.('OUT', framed, remoteIp);
        socket.write(framed);
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const nack = buildHl7Ack(
        parsed,
        'AE',
        errMsg.slice(0, 80),
        this.opts.receivingApp,
        this.opts.receivingFacility
      );
      const framed = wrapMllp(nack);
      this.opts.onRaw?.('OUT', framed, remoteIp);
      socket.write(framed);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.clientSocket) {
      this.clientSocket.destroy();
      this.clientSocket = null;
    }
    for (const s of this.activeSockets) {
      s.destroy();
    }
    this.activeSockets.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
