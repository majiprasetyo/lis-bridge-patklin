import type { BridgeStore } from '../db/store.ts';
import type {
  DriverType,
  LisConfig,
  LisOrderInfo,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { McuHajiAdapter } from './mcuhaji.ts';

interface Base44Specimen {
  id: string;
  order_id: string;
  no_lab: string;
  barcode: string;
  jenis_spesimen?: string;
}

interface Base44Order {
  id: string;
  no_lab: string;
  patient_id: string;
  nama_pasien: string;
  tgl_lahir?: string;
  jenis_kelamin?: 'L' | 'P';
  prioritas?: 'rutin' | 'cito';
  status: string;
}

interface Base44OrderItem {
  id: string;
  order_id: string;
  no_lab: string;
  test_kode: string;
  test_nama: string;
  bagian?: string;
  jenis_spesimen?: string;
  status?: string;
}

interface Base44Result {
  id: string;
  order_item_id: string;
  order_id: string;
  status: string;
  versi?: number;
}

export type Base44Flag = 'N' | 'L' | 'H' | 'LL' | 'HH' | 'kritis';

export function mapToBase44Flag(rawFlag?: string): Base44Flag {
  const raw = (rawFlag ?? '').trim().toUpperCase();
  if (!raw) return 'N';
  // Mindray BC-20s/30s combines flags with '~', e.g. 'H~N', 'L~A', 'H~A'
  const tokens = raw.split('~').map((t) => t.trim()).filter(Boolean);
  for (const f of tokens) {
    if (f === 'KRITIS' || f === 'CRITICAL' || f === 'PANIC') return 'kritis';
  }
  for (const f of tokens) {
    if (f === 'LL' || f === '<<') return 'LL';
    if (f === 'HH' || f === '>>') return 'HH';
  }
  for (const f of tokens) {
    if (f === 'L' || f === '<') return 'L';
    if (f === 'H' || f === '>') return 'H';
  }
  for (const f of tokens) {
    if (f === 'A' || f === 'POS' || f === '*') return 'H';
  }
  return 'N';
}

function parseNumericValue(value: string): number | undefined {
  const cleaned = value.trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : undefined;
}

function mapSpecimenToR910Code(jenisSpesimen?: string): string {
  const s = (jenisSpesimen ?? '').toLowerCase();
  if (s.includes('urin')) return 'U';
  if (s.includes('plasma')) return 'P';
  if (s.includes('csf') || s.includes('liquor')) return 'C';
  return 'S';
}

function extractList<T>(json: unknown): T[] {
  if (Array.isArray(json)) return json as T[];
  if (json && typeof json === 'object') {
    const obj = json as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as T[];
    if (Array.isArray(obj.data)) return obj.data as T[];
    if (Array.isArray(obj.results)) return obj.results as T[];
  }
  return [];
}

export class LisForwarder {
  private cfg: LisConfig;
  private store: BridgeStore;
  private mappings: TestMappingsConfig;
  private mcuHaji = new McuHajiAdapter();
  private timer: NodeJS.Timeout | null = null;
  private processing = false;

  constructor(cfg: LisConfig, store: BridgeStore, mappings: TestMappingsConfig = {}) {
    this.cfg = cfg;
    this.store = store;
    this.mappings = mappings;
  }

  getActiveEndpointLabel(): string {
    if (this.cfg.mode === 'mcuhaji') {
      return `MCU Haji Base44 (${this.cfg.base44ApiBaseUrl ?? 'not-configured'})`;
    }
    if (this.cfg.mode === 'base44') {
      return `Base44 (${this.cfg.base44ApiBaseUrl ?? 'not-configured'})`;
    }
    return this.cfg.resultEndpointUrl;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, Math.max(1000, this.cfg.retryIntervalMs));
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async flushOnce(): Promise<void> {
    if (this.processing) return;
    this.processing = true;
    try {
      const items = this.store.getDueOutboxItems(20);
      for (const item of items) {
        await this.deliverOne(item.id, item.attempts, item.payload_json);
      }
    } finally {
      this.processing = false;
    }
  }

  private async fetchJson(
    url: string,
    init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }
  ): Promise<{ status: number; json: unknown }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
    try {
      const headers: Record<string, string> = {
        accept: 'application/json',
      };
      if (init.body !== undefined) {
        headers['content-type'] = 'application/json';
      }
      if (this.cfg.apiKey) {
        headers['authorization'] = `Bearer ${this.cfg.apiKey}`;
      }

      const res = await fetch(url, {
        method: init.method,
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });

      const text = await res.text().catch(() => '');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} ${text.slice(0, 160)}`.trim());
      }
      const json = text ? JSON.parse(text) : null;
      return { status: res.status, json };
    } finally {
      clearTimeout(timeout);
    }
  }

  private base44Url(entity: string, id?: string, query?: Record<string, unknown>): string {
    const base = (this.cfg.base44ApiBaseUrl ?? '').replace(/\/$/, '');
    let url = id ? `${base}/${entity}/${encodeURIComponent(id)}` : `${base}/${entity}`;
    if (query) {
      const params = new URLSearchParams();
      params.set('q', JSON.stringify(query));
      params.set('limit', '100');
      url += `?${params.toString()}`;
    }
    return url;
  }

  private async findBase44OrderBySampleId(
    sampleId: string
  ): Promise<{ order: Base44Order; specimen?: Base44Specimen } | null> {
    // 1. Try matching Specimen.barcode first
    const specRes = await this.fetchJson(this.base44Url('Specimen', undefined, { barcode: sampleId }), {
      method: 'GET',
    });
    const specimens = extractList<Base44Specimen>(specRes.json);
    if (specimens.length > 0) {
      const spec = specimens[0];
      const ordRes = await this.fetchJson(this.base44Url('Order', spec.order_id), { method: 'GET' });
      const order = ordRes.json as Base44Order | null;
      if (order && order.id) {
        return { order, specimen: spec };
      }
    }

    // 2. Fallback: match Order.no_lab directly
    const ordListRes = await this.fetchJson(this.base44Url('Order', undefined, { no_lab: sampleId }), {
      method: 'GET',
    });
    const orders = extractList<Base44Order>(ordListRes.json);
    if (orders.length > 0) {
      return { order: orders[0] };
    }

    return null;
  }

  private findMatchingOrderItem(
    item: NormalizedResultItem,
    orderItems: Base44OrderItem[]
  ): Base44OrderItem | undefined {
    const candidates = new Set<string>([
      item.lisCode.trim().toUpperCase(),
      item.rawCode.trim().toUpperCase(),
      ...(item.lisCodeAliases ?? []).map((a) => a.trim().toUpperCase()),
    ]);
    return orderItems.find((oi) => candidates.has(oi.test_kode.trim().toUpperCase()));
  }

  private async deliverToBase44(msg: NormalizedLabMessage): Promise<void> {
    if (!this.cfg.base44ApiBaseUrl) {
      throw new Error('base44ApiBaseUrl belum dikonfigurasi di config/instruments.json');
    }

    const found = await this.findBase44OrderBySampleId(msg.sampleId);
    if (!found) {
      throw new Error(`Order/Specimen dengan barcode/no_lab '${msg.sampleId}' tidak ditemukan di Base44 LIS`);
    }
    const { order } = found;

    const oiRes = await this.fetchJson(this.base44Url('OrderItem', undefined, { order_id: order.id }), {
      method: 'GET',
    });
    const orderItems = extractList<Base44OrderItem>(oiRes.json);

    const existingRes = await this.fetchJson(this.base44Url('Result', undefined, { order_id: order.id }), {
      method: 'GET',
    });
    const existingResults = extractList<Base44Result>(existingRes.json);
    const existingByOrderItemId = new Map(existingResults.map((r) => [r.order_item_id, r]));

    let writtenCount = 0;
    const nowIso = new Date().toISOString();

    for (const item of msg.items) {
      if (item.valueType === 'graphic' || item.valueType === 'flag') continue;

      const matchedOi = this.findMatchingOrderItem(item, orderItems);
      if (!matchedOi) continue;

      const existing = existingByOrderItemId.get(matchedOi.id);
      // Clinical safety: NEVER overwrite verified or validated lab results
      if (existing && (existing.status === 'diverifikasi' || existing.status === 'divalidasi')) {
        continue;
      }

      const b44Flag = mapToBase44Flag(item.abnormalFlag);
      const isKritis = b44Flag === 'kritis' || b44Flag === 'LL' || b44Flag === 'HH';
      const numericVal = parseNumericValue(item.value);
      const noteParts: string[] = [];
      if (msg.comments.length > 0) noteParts.push(msg.comments.join('; '));
      if (item.abnormalFlag && item.abnormalFlag !== b44Flag) {
        noteParts.push(`RawFlag:${item.abnormalFlag}`);
      }

      const resultPayload: Record<string, unknown> = {
        order_item_id: matchedOi.id,
        order_id: order.id,
        patient_id: order.patient_id,
        no_lab: order.no_lab,
        test_kode: matchedOi.test_kode,
        test_nama: matchedOi.test_nama,
        bagian: matchedOi.bagian,
        nilai_teks: item.value,
        satuan: item.unit ?? '',
        flag: b44Flag,
        is_kritis: isKritis,
        alat: msg.instrumentName,
        lot_reagen: msg.deviceMetadata.lotNo ?? undefined,
        catatan: noteParts.length > 0 ? noteParts.join(' | ') : undefined,
        pemeriksa_email: this.cfg.bridgeOperatorEmail ?? 'bridge@labkes-pwk.local',
        waktu_hasil: nowIso,
        status: 'diperiksa',
        versi: existing?.versi ?? 1,
      };
      if (numericVal !== undefined) {
        resultPayload.nilai_angka = numericVal;
      }

      if (existing) {
        await this.fetchJson(this.base44Url('Result', existing.id), {
          method: 'PUT',
          body: resultPayload,
        });
      } else {
        await this.fetchJson(this.base44Url('Result'), {
          method: 'POST',
          body: resultPayload,
        });
      }

      if (!matchedOi.status || matchedOi.status === 'menunggu') {
        await this.fetchJson(this.base44Url('OrderItem', matchedOi.id), {
          method: 'PUT',
          body: { status: 'diperiksa' },
        });
      }

      writtenCount += 1;
    }

    if (writtenCount === 0) {
      throw new Error(
        `Order '${order.no_lab}' ditemukan, tetapi tidak ada kode tes yang cocok dengan OrderItem di Base44 (cek config/test-mappings.json)`
      );
    }

    if (order.status === 'diterima' || order.status === 'sampling' || order.status === 'terdaftar') {
      await this.fetchJson(this.base44Url('Order', order.id), {
        method: 'PUT',
        body: { status: 'diperiksa' },
      });
    }
  }

  private async deliverOne(outboxId: number, currentAttempts: number, payloadJson: string): Promise<void> {
    try {
      if (this.cfg.mode === 'mcuhaji') {
        const msg = JSON.parse(payloadJson) as NormalizedLabMessage;
        await this.mcuHaji.deliverMessage(this.cfg, msg, (url, init) => this.fetchJson(url, init));
      } else if (this.cfg.mode === 'base44') {
        const msg = JSON.parse(payloadJson) as NormalizedLabMessage;
        await this.deliverToBase44(msg);
      } else {
        if (!this.cfg.resultEndpointUrl) return;
        await this.fetchJson(this.cfg.resultEndpointUrl, {
          method: 'POST',
          body: JSON.parse(payloadJson),
        });
      }
      this.store.markOutboxSent(outboxId);
    } catch (err) {
      const nextAttempts = currentAttempts + 1;
      const errMsg = err instanceof Error ? err.message : String(err);
      const backoffMs = Math.min(this.cfg.retryIntervalMs * Math.pow(2, currentAttempts), 5 * 60_000);
      this.store.markOutboxRetry(outboxId, nextAttempts, this.cfg.maxRetries, errMsg, backoffMs);
    }
  }

  private reverseMapLisCodeToInstrument(driver: DriverType, lisCode: string): string | null {
    const table = this.mappings[driver] ?? {};
    const target = lisCode.trim().toUpperCase();
    for (const [instrumentCode, entry] of Object.entries(table)) {
      const aliases = (entry.lisCodeAliases ?? []).map((a) => a.trim().toUpperCase());
      if (
        entry.lisCode.trim().toUpperCase() === target ||
        aliases.includes(target) ||
        instrumentCode.trim().toUpperCase() === target
      ) {
        return instrumentCode;
      }
    }
    return null;
  }

  /**
   * Looks up pending test orders for a barcode (used by DiaSys respons 910 IDEE Host Query).
   * 1. Checks local SQLite `pending_orders` table first.
   * 2. In `base44` mode: queries Specimen/Order/OrderItem and reverse-maps `test_kode` to analyzer codes.
   * 3. In `generic-http` mode: calls GET `<orderQueryEndpointUrl>/<sampleId>`.
   */
  async lookupOrderForSample(sampleId: string, driver: DriverType = 'diasys-r910'): Promise<LisOrderInfo | null> {
    const local = this.store.getPendingOrder(sampleId);
    if (local) return local;

    if (this.cfg.mode === 'base44') {
      try {
        const found = await this.findBase44OrderBySampleId(sampleId);
        if (!found) return null;
        const { order, specimen } = found;

        const oiRes = await this.fetchJson(this.base44Url('OrderItem', undefined, { order_id: order.id }), {
          method: 'GET',
        });
        const orderItems = extractList<Base44OrderItem>(oiRes.json);
        const pendingItems = orderItems.filter((oi) => !oi.status || oi.status === 'menunggu');

        const instrumentTests: string[] = [];
        for (const oi of pendingItems) {
          const mappedCode = this.reverseMapLisCodeToInstrument(driver, oi.test_kode);
          if (mappedCode) {
            instrumentTests.push(mappedCode);
          }
        }
        // For DiaSys chemistry analyzers, skip if no mapped chemistry tests exist.
        // For Hematology analyzers (Mindray BC-20s/30s ORM^O01), return patient demographics whenever Order exists.
        if (instrumentTests.length === 0 && driver === 'diasys-r910') return null;

        const nameParts = (order.nama_pasien ?? '').trim().split(/\s+/);
        const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : nameParts[0] ?? '';
        const firstName = nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : '';

        return {
          sampleId,
          patientId: order.patient_id,
          patientLastName: lastName,
          patientFirstName: firstName,
          patientDob: order.tgl_lahir ? order.tgl_lahir.replace(/-/g, '') : undefined,
          patientGender: order.jenis_kelamin === 'L' ? 'M' : order.jenis_kelamin === 'P' ? 'F' : 'U',
          sampleType: mapSpecimenToR910Code(specimen?.jenis_spesimen ?? pendingItems[0]?.jenis_spesimen),
          priority: order.prioritas === 'cito' ? 'S' : 'R',
          tests: instrumentTests,
        };
      } catch {
        return null;
      }
    }

    const baseUrl = this.cfg.orderQueryEndpointUrl;
    if (!baseUrl) return null;

    try {
      const targetUrl = `${baseUrl.replace(/\/$/, '')}/${encodeURIComponent(sampleId)}`;
      const res = await this.fetchJson(targetUrl, { method: 'GET' });
      return (res.json as LisOrderInfo | null) ?? null;
    } catch {
      return null;
    }
  }

  async enqueueAndTrySend(msg: NormalizedLabMessage): Promise<{ resultId: number; outboxId: number }> {
    const saved = this.store.saveLabResult(msg, this.cfg.forwardQcResults);
    void this.flushOnce();
    return saved;
  }
}
