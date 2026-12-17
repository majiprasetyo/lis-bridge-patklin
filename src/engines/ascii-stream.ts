import net from 'node:net';
import type { SerialConfig, TransportType } from '../types.ts';

const STX = 0x02;
const ETX = 0x03;

export interface AsciiStreamEngineOptions {
  instrumentId: string;
  transport: TransportType;
  host?: string;
  port?: number;
  serial?: SerialConfig;
  idleTimeoutMs?: number;
  onRaw?: (direction: 'IN' | 'OUT', data: Buffer) => void;
  onBlock: (rawText: string) => Promise<void> | void;
  onStateChange?: (state: 'listening' | 'connected' | 'disconnected' | 'error', detail?: string) => void;
}

export class AsciiStreamEngine {
  private opts: AsciiStreamEngineOptions;
  private server: net.Server | null = null;
  private activeSockets = new Set<net.Socket>();
  private serialPortInstance: { close: (cb?: () => void) => void } | null = null;
  private stopped = false;

  constructor(opts: AsciiStreamEngineOptions) {
    this.opts = opts;
  }

  getActiveConnectionCount(): number {
    if (this.opts.transport === 'serial') {
      return this.serialPortInstance ? 1 : 0;
    }
    return this.activeSockets.size;
  }

  async start(): Promise<void> {
    this.stopped = false;
    if (this.opts.transport === 'serial') {
      await this.startSerial();
    } else if (this.opts.transport === 'tcp-server') {
      await this.startTcpServer();
    } else {
      this.startTcpClient();
    }
  }

  private createAccumulator(): { push: (chunk: Buffer) => void; destroy: () => void } {
    let rxBuffer: Buffer = Buffer.alloc(0);
    let idleTimer: NodeJS.Timeout | null = null;
    const idleMs = this.opts.idleTimeoutMs ?? 1200;

    const emitText = (buf: Buffer): void => {
      const cleaned = buf
        .toString('utf8')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
        .trim();
      if (cleaned.length > 0) {
        void Promise.resolve(this.opts.onBlock(cleaned)).catch((err) => {
          this.opts.onStateChange?.('error', err instanceof Error ? err.message : String(err));
        });
      }
    };

    const scheduleIdleFlush = (): void => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (rxBuffer.length > 0) {
          const payload = rxBuffer;
          rxBuffer = Buffer.alloc(0);
          emitText(payload);
        }
      }, idleMs);
    };

    const push = (chunk: Buffer): void => {
      this.opts.onRaw?.('IN', chunk);
      rxBuffer = Buffer.concat([rxBuffer, chunk]);

      // Mode 1: Framed with STX (0x02) ... ETX (0x03)
      while (true) {
        const stxIdx = rxBuffer.indexOf(STX);
        const etxIdx = stxIdx !== -1 ? rxBuffer.indexOf(ETX, stxIdx + 1) : -1;
        if (stxIdx !== -1 && etxIdx !== -1) {
          const block = rxBuffer.subarray(stxIdx + 1, etxIdx);
          rxBuffer = rxBuffer.subarray(etxIdx + 1);
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
          emitText(block);
          continue;
        }
        break;
      }

      // Mode 2: Mindray UA-600/600T Table 9.2 TAB-delimited frames:
      // Real hardware sends: Header (Date/Time/SampleID) -> blank line -> test rows (contain 0x09 TAB) -> next Header (YYYY-MM-DD) directly (no trailing blank line).
      // Some firmware/simulators also end each frame with a trailing blank CRLF line.
      while (rxBuffer.indexOf(STX) === -1) {
        const firstTab = rxBuffer.indexOf(0x09);
        if (firstTab === -1) break;

        // latin1 gives exact 1:1 byte-offset mapping with Buffer
        const afterTab = rxBuffer.subarray(firstTab).toString('latin1');
        const nextDateMatch = /\r?\n(?=\d{4}[-/]\d{2}[-/]\d{2}\r?\n)/.exec(afterTab);
        const blankMatch = /\r\n\r\n|\n\n/.exec(afterTab);

        const nextDateIdx = nextDateMatch ? firstTab + nextDateMatch.index : -1;
        const blankIdx = blankMatch ? firstTab + blankMatch.index : -1;

        let splitIdx = -1;
        let skipLen = 0;
        if (nextDateIdx !== -1 && (blankIdx === -1 || nextDateIdx < blankIdx)) {
          // Back-to-back UA-600T records: split right before the next record's YYYY-MM-DD line
          splitIdx = nextDateIdx;
          skipLen = nextDateMatch![0].length;
        } else if (blankIdx !== -1) {
          // Single or simulator record terminated by trailing blank line (before any next date)
          splitIdx = blankIdx;
          skipLen = blankMatch![0].length;
        }
        if (splitIdx === -1) break;

        const block = rxBuffer.subarray(0, splitIdx);
        rxBuffer = rxBuffer.subarray(splitIdx + skipLen);
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        emitText(block);
      }

      // Mode 3: Plain print-block without STX/ETX or trailing blank line -> flush after idle timeout
      if (rxBuffer.length > 0) {
        scheduleIdleFlush();
      }
    };

    const destroy = (): void => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    return { push, destroy };
  }

  private async startTcpServer(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const server = net.createServer((socket) => {
        this.activeSockets.add(socket);
        this.opts.onStateChange?.('connected');
        const acc = this.createAccumulator();

        socket.on('data', (chunk: Buffer) => acc.push(chunk));
        socket.on('error', (err) => this.opts.onStateChange?.('error', err.message));
        socket.on('close', () => {
          acc.destroy();
          this.activeSockets.delete(socket);
          if (this.activeSockets.size === 0 && !this.stopped) {
            this.opts.onStateChange?.('listening');
          }
        });
      });
      server.on('error', (err) => {
        this.opts.onStateChange?.('error', err.message);
        reject(err);
      });
      server.listen(this.opts.port ?? 5300, this.opts.host ?? '0.0.0.0', () => {
        this.server = server;
        this.opts.onStateChange?.('listening');
        resolve();
      });
    });
  }

  private startTcpClient(): void {
    if (this.stopped) return;
    const socket = net.createConnection({
      host: this.opts.host ?? '127.0.0.1',
      port: this.opts.port ?? 5300,
    });
    const acc = this.createAccumulator();
    this.activeSockets.add(socket);

    socket.on('connect', () => this.opts.onStateChange?.('connected'));
    socket.on('data', (chunk: Buffer) => acc.push(chunk));
    socket.on('error', (err) => this.opts.onStateChange?.('error', err.message));
    socket.on('close', () => {
      acc.destroy();
      this.activeSockets.delete(socket);
      if (!this.stopped) {
        this.opts.onStateChange?.('disconnected', 'Reconnecting in 5s...');
        setTimeout(() => this.startTcpClient(), 5000);
      }
    });
  }

  private async startSerial(): Promise<void> {
    const cfg = this.opts.serial;
    if (!cfg) {
      throw new Error(`Konfigurasi serial tidak ditemukan untuk ${this.opts.instrumentId}`);
    }
    let SerialPortCtor: new (opts: Record<string, unknown>) => {
      on: (event: string, listener: (...args: unknown[]) => void) => void;
      close: (cb?: () => void) => void;
    };

    try {
      const mod = (await import('serialport')) as unknown as {
        SerialPort: typeof SerialPortCtor;
      };
      SerialPortCtor = mod.SerialPort;
    } catch {
      this.opts.onStateChange?.(
        'error',
        `Paket 'serialport' belum terpasang. Jalankan 'npm install serialport' di PC Patklin untuk membuka ${cfg.path}, atau gunakan RS232-to-TCP converter.`
      );
      return;
    }

    const port = new SerialPortCtor({
      path: cfg.path,
      baudRate: cfg.baudRate,
      dataBits: cfg.dataBits ?? 8,
      stopBits: cfg.stopBits ?? 1,
      parity: cfg.parity ?? 'none',
    });

    const acc = this.createAccumulator();
    this.serialPortInstance = port;

    port.on('open', () => this.opts.onStateChange?.('connected', `Serial ${cfg.path} @ ${cfg.baudRate}`));
    port.on('data', (chunk: unknown) => acc.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))));
    port.on('error', (err: unknown) =>
      this.opts.onStateChange?.('error', err instanceof Error ? err.message : String(err))
    );
    port.on('close', () => {
      acc.destroy();
      this.serialPortInstance = null;
      if (!this.stopped) {
        this.opts.onStateChange?.('disconnected', `Serial ${cfg.path} tertutup`);
      }
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const s of this.activeSockets) {
      s.destroy();
    }
    this.activeSockets.clear();
    if (this.serialPortInstance) {
      await new Promise<void>((resolve) => this.serialPortInstance!.close(() => resolve()));
      this.serialPortInstance = null;
    }
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
  }
}
