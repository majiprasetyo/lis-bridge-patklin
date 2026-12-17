import { BridgeStore } from './db/store.ts';
import { parseCaretiumXca30Block } from './drivers/caretium-xca30.ts';
import {
  buildDiasysR910OrderResponse,
  parseDiasysR910Message,
} from './drivers/diasys-r910.ts';
import {
  buildMindrayBc20s30sOrrResponse,
  parseMindrayBc20s30sMessage,
} from './drivers/mindray-bc20s-30s.ts';
import {
  buildMindrayBsChemAstmOrderResponse,
  buildMindrayBsChemGroupQueryResponses,
  buildMindrayBsChemQueryResponses,
  parseMindrayBsChemAstmMessage,
  parseMindrayBsChemHl7Message,
} from './drivers/mindray-bs-chem.ts';
import { parseMindrayUa600Block } from './drivers/mindray-ua600.ts';
import {
  buildSdBiosensorF200Ack,
  parseSdBiosensorF200Message,
} from './drivers/sdbiosensor-f200.ts';
import { parseSysmexXn330Message } from './drivers/sysmex-xn330.ts';
import { AsciiStreamEngine } from './engines/ascii-stream.ts';
import { AstmEngine } from './engines/astm.ts';
import { Hl7MllpEngine } from './engines/hl7-mllp.ts';
import { LisForwarder } from './lis/forwarder.ts';
import type {
  AppConfig,
  InstrumentConfig,
  InstrumentRuntimeStatus,
  TestMappingsConfig,
} from './types.ts';

interface ManagedEngine {
  stop: () => Promise<void>;
  getActiveConnectionCount: () => number;
}

export class LisBridgeApp {
  public readonly config: AppConfig;
  public readonly mappings: TestMappingsConfig;
  public readonly store: BridgeStore;
  public readonly forwarder: LisForwarder;
  private engines = new Map<string, ManagedEngine>();
  private statuses = new Map<string, InstrumentRuntimeStatus>();
  private pendingBsGroupDsrs = new Map<string, string[]>();

  constructor(config: AppConfig, mappings: TestMappingsConfig, dbPath: string) {
    this.config = config;
    this.mappings = mappings;
    this.store = new BridgeStore(dbPath);
    this.forwarder = new LisForwarder(config.lis, this.store, mappings);
  }

  getStatuses(): InstrumentRuntimeStatus[] {
    return Array.from(this.statuses.values()).map((st) => {
      const eng = this.engines.get(st.id);
      return {
        ...st,
        activeConnections: eng ? eng.getActiveConnectionCount() : 0,
      };
    });
  }

  private updateStatus(
    id: string,
    patch: Partial<Pick<InstrumentRuntimeStatus, 'state' | 'lastActivityAt' | 'lastError' | 'messagesReceived'>>
  ): void {
    const existing = this.statuses.get(id);
    if (!existing) return;
    Object.assign(existing, patch);
  }

  private formatEndpoint(inst: InstrumentConfig): string {
    if (inst.transport === 'serial') {
      return `${inst.serial?.path ?? 'COM?'} @ ${inst.serial?.baudRate ?? 9600}`;
    }
    return `${inst.host ?? '0.0.0.0'}:${inst.port ?? 0} (${inst.transport})`;
  }

  async start(): Promise<void> {
    this.forwarder.start();

    for (const inst of this.config.instruments) {
      const baseStatus: InstrumentRuntimeStatus = {
        id: inst.id,
        name: inst.name,
        driver: inst.driver,
        transport: inst.transport,
        endpoint: this.formatEndpoint(inst),
        state: inst.enabled ? 'starting' : 'disabled',
        messagesReceived: 0,
        activeConnections: 0,
      };
      this.statuses.set(inst.id, baseStatus);

      if (!inst.enabled) continue;

      if (
        inst.driver === 'sysmex-xn330' ||
        inst.driver === 'diasys-r910' ||
        (inst.driver === 'mindray-bs-chem' && String(inst.options?.protocol ?? 'hl7').toLowerCase() === 'astm')
      ) {
        await this.startAstmInstrument(inst);
      } else if (
        inst.driver === 'sdbiosensor-f200' ||
        inst.driver === 'mindray-bc20s-30s' ||
        inst.driver === 'mindray-bs-chem'
      ) {
        await this.startHl7Instrument(inst);
      } else if (inst.driver === 'mindray-ua600' || inst.driver === 'caretium-xca30') {
        await this.startAsciiInstrument(inst);
      }
    }
  }

  private async startAstmInstrument(inst: InstrumentConfig): Promise<void> {
    if (inst.transport === 'serial') {
      this.updateStatus(inst.id, {
        state: 'error',
        lastError: 'Gunakan koneksi TCP/IP (atau RS232-to-TCP converter) untuk engine ASTM ini.',
      });
      return;
    }

    const engine = new AstmEngine({
      instrumentId: inst.id,
      mode: inst.transport,
      host: inst.host ?? '0.0.0.0',
      port: inst.port ?? 5100,
      frameSize: Number(inst.options?.frameSize ?? 230),
      ackTimeoutMs: Number(inst.options?.ackTimeoutMs ?? 15000),
      onRaw: (direction, data) => {
        this.store.logRaw(inst.id, direction, 'ASTM', data);
        this.updateStatus(inst.id, { lastActivityAt: new Date().toISOString() });
      },
      onStateChange: (state, detail) => {
        this.updateStatus(inst.id, {
          state,
          lastError: state === 'error' ? detail : undefined,
        });
      },
      onMessage: async (records, rawSession, ctx) => {
        const rawLogId = this.store.logRaw(inst.id, 'IN', 'ASTM-SESSION', rawSession);
        const cur = this.statuses.get(inst.id);
        this.updateStatus(inst.id, {
          lastActivityAt: new Date().toISOString(),
          messagesReceived: (cur?.messagesReceived ?? 0) + 1,
        });

        if (inst.driver === 'sysmex-xn330') {
          const parsed = parseSysmexXn330Message(records, inst, this.mappings);
          if (parsed) {
            parsed.rawLogId = rawLogId;
            await this.forwarder.enqueueAndTrySend(parsed);
          }
          return;
        }

        if (inst.driver === 'mindray-bs-chem') {
          const outcome = parseMindrayBsChemAstmMessage(records, inst, this.mappings);
          if (outcome.kind === 'query' && outcome.querySampleIds) {
            for (const sid of outcome.querySampleIds) {
              const order = await this.forwarder.lookupOrderForSample(sid, inst.driver);
              const replyRecords = buildMindrayBsChemAstmOrderResponse(order, sid, outcome.senderId);
              this.store.logRaw(inst.id, 'OUT', 'ASTM-ORDER-REPLY', replyRecords.join('\n'));
              await ctx.sendRecords(replyRecords);
            }
          } else if (outcome.kind === 'result' && outcome.result) {
            outcome.result.rawLogId = rawLogId;
            await this.forwarder.enqueueAndTrySend(outcome.result);
          }
          return;
        }

        // DiaSys respons 910 (Bidirectional: Result OR IDEE Host Query)
        const outcome = parseDiasysR910Message(records, inst, this.mappings);
        if (outcome.kind === 'query' && outcome.querySampleIds) {
          for (const sid of outcome.querySampleIds) {
            const order = await this.forwarder.lookupOrderForSample(sid, inst.driver);
            const replyRecords = buildDiasysR910OrderResponse(order, sid, inst, outcome.senderId);
            this.store.logRaw(inst.id, 'OUT', 'ASTM-ORDER-REPLY', replyRecords.join('\n'));
            await ctx.sendRecords(replyRecords);
          }
        } else if (outcome.kind === 'result' && outcome.result) {
          outcome.result.rawLogId = rawLogId;
          await this.forwarder.enqueueAndTrySend(outcome.result);
        }
      },
    });

    await engine.start();
    this.engines.set(inst.id, engine);
  }

  private async startHl7Instrument(inst: InstrumentConfig): Promise<void> {
    const engine = new Hl7MllpEngine({
      instrumentId: inst.id,
      mode: inst.transport === 'tcp-client' ? 'tcp-client' : 'tcp-server',
      host: inst.host ?? '0.0.0.0',
      port:
        inst.port ??
        (inst.driver === 'mindray-bc20s-30s'
          ? 5150
          : inst.driver === 'mindray-bs-chem'
          ? 5250
          : 5200),
      reconnectIntervalMs: Number(inst.options?.reconnectIntervalMs ?? 5000),
      receivingApp: String(inst.options?.receivingApp ?? 'LIS-BRIDGE'),
      receivingFacility: String(inst.options?.receivingFacility ?? 'PATKLIN'),
      ignoreHeartbeatByte: inst.options?.ignoreHeartbeatByte !== false,
      gracefulCloseAfterAck:
        inst.driver === 'sdbiosensor-f200'
          ? inst.options?.gracefulCloseAfterAck !== false
          : Boolean(inst.options?.gracefulCloseAfterAck),
      onRaw: (direction, data) => {
        this.store.logRaw(inst.id, direction, 'HL7-MLLP', data);
        this.updateStatus(inst.id, { lastActivityAt: new Date().toISOString() });
      },
      onStateChange: (state, detail) => {
        this.updateStatus(inst.id, {
          state,
          lastError: state === 'error' ? detail : undefined,
        });
      },
      onMessage: async (hl7) => {
        const msgUpper = hl7.messageType.toUpperCase();
        const msgTag = msgUpper.startsWith('ORM')
          ? 'HL7-ORM'
          : msgUpper.startsWith('QRY')
          ? 'HL7-QRY'
          : msgUpper.startsWith('ACK')
          ? 'HL7-ACK'
          : 'HL7-ORU';
        const rawLogId = this.store.logRaw(inst.id, 'IN', msgTag, hl7.raw);
        const cur = this.statuses.get(inst.id);
        this.updateStatus(inst.id, {
          lastActivityAt: new Date().toISOString(),
          messagesReceived: (cur?.messagesReceived ?? 0) + 1,
        });

        if (inst.driver === 'mindray-bs-chem') {
          const outcome = parseMindrayBsChemHl7Message(hl7, inst, this.mappings);
          if (outcome.kind === 'ack') {
            const queue = this.pendingBsGroupDsrs.get(inst.id);
            if (queue && queue.length > 0) {
              const nextDsr = queue.shift()!;
              if (queue.length === 0) {
                this.pendingBsGroupDsrs.delete(inst.id);
              }
              this.store.logRaw(inst.id, 'OUT', 'HL7-DSR', nextDsr);
              return nextDsr;
            }
            return null;
          }
          if (outcome.kind === 'query') {
            this.pendingBsGroupDsrs.delete(inst.id);
            if (outcome.isGroupQuery) {
              const orders = await this.forwarder.lookupPendingOrdersInRange(
                outcome.queryStartTime,
                outcome.queryEndTime,
                inst.driver
              );
              const { qck, dsrs } = buildMindrayBsChemGroupQueryResponses(hl7, orders);
              if (dsrs.length === 0) {
                this.store.logRaw(inst.id, 'OUT', 'HL7-DSR', qck);
                return [qck];
              }
              if (dsrs.length > 1) {
                this.pendingBsGroupDsrs.set(inst.id, dsrs.slice(1));
              }
              const firstBatch = [qck, dsrs[0]];
              for (const r of firstBatch) {
                this.store.logRaw(inst.id, 'OUT', 'HL7-DSR', r);
              }
              return firstBatch;
            }
            const sid = outcome.querySampleId ?? '';
            const order = sid ? await this.forwarder.lookupOrderForSample(sid, inst.driver) : null;
            const replies = buildMindrayBsChemQueryResponses(hl7, order, sid);
            for (const r of replies) {
              this.store.logRaw(inst.id, 'OUT', 'HL7-DSR', r);
            }
            return replies;
          }
          if (outcome.kind === 'result') {
            const list = outcome.results && outcome.results.length > 0
              ? outcome.results
              : outcome.result
              ? [outcome.result]
              : [];
            for (const msg of list) {
              msg.rawLogId = rawLogId;
              await this.forwarder.enqueueAndTrySend(msg);
            }
          }
          return outcome.ack;
        }

        if (inst.driver === 'mindray-bc20s-30s') {
          const outcome = parseMindrayBc20s30sMessage(hl7, inst, this.mappings);
          if (outcome.kind === 'query' && outcome.querySampleId) {
            const order = await this.forwarder.lookupOrderForSample(outcome.querySampleId, inst.driver);
            const orrReply = buildMindrayBc20s30sOrrResponse(hl7, order, outcome.querySampleId, inst);
            this.store.logRaw(inst.id, 'OUT', 'HL7-ORR', orrReply);
            return orrReply;
          }
          if (outcome.kind === 'result') {
            const list = outcome.results && outcome.results.length > 0
              ? outcome.results
              : outcome.result
              ? [outcome.result]
              : [];
            for (const msg of list) {
              msg.rawLogId = rawLogId;
              await this.forwarder.enqueueAndTrySend(msg);
            }
          }
          return;
        }

        const parsed = parseSdBiosensorF200Message(hl7, inst, this.mappings);
        if (parsed) {
          parsed.rawLogId = rawLogId;
          await this.forwarder.enqueueAndTrySend(parsed);
        }
        return buildSdBiosensorF200Ack(
          hl7,
          'CA',
          String(inst.options?.receivingApp ?? 'LIS-BRIDGE'),
          String(inst.options?.receivingFacility ?? 'PATKLIN')
        );
      },
    });

    await engine.start();
    this.engines.set(inst.id, engine);
  }

  private async startAsciiInstrument(inst: InstrumentConfig): Promise<void> {
    const engine = new AsciiStreamEngine({
      instrumentId: inst.id,
      transport: inst.transport,
      host: inst.host ?? '0.0.0.0',
      port: inst.port ?? 5300,
      serial: inst.serial,
      idleTimeoutMs: Number(inst.options?.idleTimeoutMs ?? 1200),
      onRaw: (direction, data) => {
        this.store.logRaw(inst.id, direction, 'ASCII-RAW', data);
        this.updateStatus(inst.id, { lastActivityAt: new Date().toISOString() });
      },
      onStateChange: (state, detail) => {
        this.updateStatus(inst.id, {
          state,
          lastError: state === 'error' ? detail : undefined,
        });
      },
      onBlock: async (rawText) => {
        const rawLogId = this.store.logRaw(inst.id, 'IN', 'ASCII-BLOCK', rawText);
        const cur = this.statuses.get(inst.id);
        this.updateStatus(inst.id, {
          lastActivityAt: new Date().toISOString(),
          messagesReceived: (cur?.messagesReceived ?? 0) + 1,
        });
        if (inst.driver === 'caretium-xca30') {
          const parsedList = parseCaretiumXca30Block(rawText, inst, this.mappings);
          for (const parsed of parsedList) {
            parsed.rawLogId = rawLogId;
            await this.forwarder.enqueueAndTrySend(parsed);
          }
          return;
        }
        const parsed = parseMindrayUa600Block(rawText, inst, this.mappings);
        if (parsed) {
          parsed.rawLogId = rawLogId;
          await this.forwarder.enqueueAndTrySend(parsed);
        }
      },
    });

    await engine.start();
    this.engines.set(inst.id, engine);
  }

  async stop(): Promise<void> {
    this.forwarder.stop();
    for (const eng of this.engines.values()) {
      await eng.stop();
    }
    this.engines.clear();
    this.store.close();
  }
}
