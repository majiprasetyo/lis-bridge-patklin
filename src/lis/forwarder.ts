import type { BridgeStore } from '../db/store.ts';
import type {
  DriverType,
  GeneralLisTargetConfig,
  LisConfig,
  LisOrderInfo,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import {
  HEMATOLOGY_DIFF_PARAMS,
  HEMATOLOGY_DRIVERS,
  classifySampleForHematology,
  extractHematologyRowFromMessage,
  parseAnalyzerValue,
} from './hematology-rules.ts';
import { deliverQcToGeneralLis } from './qc-forwarder.ts';
import {
  McuHajiAdapter,
  comparePersonNames,
  normalizePersonName,
  parseCompactMcuHajiSampleId,
  parseNameAndSeqSampleId,
} from './mcuhaji.ts';

const GENERAL_LIS_DIFF_KODES: Record<(typeof HEMATOLOGY_DIFF_PARAMS)[number]['key'], string> = {
  basofil: 'DIFF-BAS',
  eosinofil: 'DIFF-EOS',
  neutrofilBatang: 'DIFF-BAT',
  neutrofilSegmen: 'DIFF-NEU',
  limfosit: 'DIFF-LIM',
  monosit: 'DIFF-MON',
};
const GENERAL_LIS_DIFF_CODE_SET = new Set<string>(Object.values(GENERAL_LIS_DIFF_KODES));

interface Base44Specimen {
  id: string;
  order_id: string;
  no_lab: string;
  barcode: string;
  jenis_spesimen?: string;
  created_date?: string;
}

/**
 * Barcode label ringkas dari LIS Umum (label 50x25 mm, Code 128 tebal):
 *  - "261217000201"  : no. lab LK-261217-0002 + nomor tabung 01 (urutan pembuatan spesimen)
 *  - "2612170002DAR" : no. lab + kode tabung -> LK-261217-0002-DAR
 *  - "2612170002"    : no. lab saja -> LK-261217-0002
 * Mengembalikan null bila bukan format tersebut (atau tanggal tidak sah).
 */
export function parseCompactLisSampleId(sampleId: string): { noLab: string; tube?: number; barcode?: string } | null {
  const id = sampleId.trim().toUpperCase();
  const m = /^(\d{6})(\d{4})(\d{2}|[A-Z][A-Z0-9-]*)?$/.exec(id);
  if (!m) return null;
  const month = Number(m[1].slice(2, 4));
  const day = Number(m[1].slice(4, 6));
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const noLab = `LK-${m[1]}-${m[2]}`;
  const rest = m[3];
  if (!rest) return { noLab };
  if (/^\d{2}$/.test(rest)) {
    const tube = Number(rest);
    return tube > 0 ? { noLab, tube } : null;
  }
  return { noLab, barcode: `${noLab}-${rest.replace(/^-/, '')}` };
}

/** Urutan tabung dalam order: created_date, lalu barcode (sama persis dengan LIS Umum). */
export function compareSpecimenOrder(a: Base44Specimen, b: Base44Specimen): number {
  const wa = String(a.created_date || '~');
  const wb = String(b.created_date || '~');
  if (wa !== wb) return wa < wb ? -1 : 1;
  const ba = String(a.barcode || '');
  const bb = String(b.barcode || '');
  return ba < bb ? -1 : ba > bb ? 1 : 0;
}

interface Base44Order {
  id: string;
  no_lab: string;
  patient_id: string;
  nama_pasien: string;
  tgl_lahir?: string;
  jenis_kelamin?: 'L' | 'P';
  prioritas?: 'rutin' | 'cito';
  tgl_order?: string;
  created_date?: string;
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
    if (this.cfg.mode === 'dual') {
      const mcu = this.cfg.base44ApiBaseUrl ?? 'not-configured';
      const gen = this.cfg.generalLis?.apiBaseUrl ?? 'not-configured';
      return `Dual (MCU Haji: ${mcu} | LIS Umum: ${gen})`;
    }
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
    init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown },
    apiKeyOverride?: string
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
      const token = apiKeyOverride !== undefined ? apiKeyOverride : this.cfg.apiKey;
      if (token) {
        headers['authorization'] = `Bearer ${token}`;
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

  private base44Url(
    entity: string,
    id?: string,
    query?: Record<string, unknown>,
    baseUrlOverride?: string,
    limit = 100
  ): string {
    const base = (baseUrlOverride ?? this.cfg.base44ApiBaseUrl ?? '').replace(/\/$/, '');
    let url = id ? `${base}/${entity}/${encodeURIComponent(id)}` : `${base}/${entity}`;
    if (query) {
      const params = new URLSearchParams();
      if (Object.keys(query).length > 0) {
        params.set('q', JSON.stringify(query));
      }
      params.set('limit', String(limit));
      url += `?${params.toString()}`;
    }
    return url;
  }

  private getGeneralLisTarget(): GeneralLisTargetConfig {
    if (this.cfg.mode === 'dual' && this.cfg.generalLis?.apiBaseUrl) {
      return {
        autoCreateQcMaterial: this.cfg.autoCreateQcMaterial,
        ...this.cfg.generalLis,
      };
    }
    return {
      apiBaseUrl: this.cfg.base44ApiBaseUrl ?? '',
      apiKey: this.cfg.apiKey,
      bridgeOperatorEmail: this.cfg.bridgeOperatorEmail,
      autoCreateQcMaterial: this.cfg.autoCreateQcMaterial,
    };
  }

  private async findBase44OrderByCompactId(
    compact: { noLab: string; tube?: number; barcode?: string },
    target: GeneralLisTargetConfig
  ): Promise<{ order: Base44Order; specimen?: Base44Specimen } | null> {
    if (compact.barcode) {
      return this.findBase44OrderBySampleId(compact.barcode, target, false);
    }
    const ordRes = await this.fetchJson(
      this.base44Url('Order', undefined, { no_lab: compact.noLab }, target.apiBaseUrl),
      { method: 'GET' },
      target.apiKey
    );
    const order = extractList<Base44Order>(ordRes.json)[0];
    if (!order?.id) return null;
    if (!compact.tube) return { order };

    const specRes = await this.fetchJson(
      this.base44Url('Specimen', undefined, { order_id: order.id }, target.apiBaseUrl, 200),
      { method: 'GET' },
      target.apiKey
    );
    const specimens = extractList<Base44Specimen>(specRes.json).sort(compareSpecimenOrder);
    const specimen = specimens[compact.tube - 1];
    return specimen ? { order, specimen } : { order };
  }

  private async findBase44OrderBySampleId(
    sampleId: string,
    target: GeneralLisTargetConfig = this.getGeneralLisTarget(),
    allowNameFallback = false
  ): Promise<{ order: Base44Order; specimen?: Base44Specimen; fuzzyMatchNote?: string } | null> {
    const cleanId = sampleId.trim();
    const baseUrl = target.apiBaseUrl;
    const key = target.apiKey;

    // 1. Try matching Specimen.barcode first (e.g. LK-261213-0002-DAR)
    const specRes = await this.fetchJson(
      this.base44Url('Specimen', undefined, { barcode: cleanId }, baseUrl),
      { method: 'GET' },
      key
    );
    const specimens = extractList<Base44Specimen>(specRes.json);
    if (specimens.length > 0) {
      const spec = specimens[0];
      const ordRes = await this.fetchJson(
        this.base44Url('Order', spec.order_id, undefined, baseUrl),
        { method: 'GET' },
        key
      );
      const order = ordRes.json as Base44Order | null;
      if (order && order.id) {
        return { order, specimen: spec };
      }
    }

    // 2. Fallback: match Order.no_lab directly (e.g. LK-261213-0002)
    const ordListRes = await this.fetchJson(
      this.base44Url('Order', undefined, { no_lab: cleanId }, baseUrl),
      { method: 'GET' },
      key
    );
    const orders = extractList<Base44Order>(ordListRes.json);
    if (orders.length > 0) {
      return { order: orders[0] };
    }

    // 2b. Barcode label ringkas LIS Umum (261217000201 / 2612170002DAR / 2612170002)
    const compact = parseCompactLisSampleId(cleanId);
    if (compact) {
      const viaCompact = await this.findBase44OrderByCompactId(compact, target);
      if (viaCompact) return viaCompact;
    }

    // 3. Safe name fallback for general LIS orders (when operator types patient name without barcode scanner)
    if (allowNameFallback && !/^(LK|MCU|PM)-/i.test(cleanId)) {
      const { namePart, seqDigits } = parseNameAndSeqSampleId(cleanId);
      if (namePart.length >= 4) {
        const recentRes = await this.fetchJson(
          this.base44Url('Order', undefined, {}, baseUrl, 200),
          { method: 'GET' },
          key
        );
        const activeOrders = extractList<Base44Order>(recentRes.json).filter(
          (o) => o.status !== 'batal' && o.status !== 'diserahkan'
        );

        const matchSeq = (o: Base44Order) => {
          if (!seqDigits) return true;
          const tail = (o.no_lab ?? '').trim();
          return tail.endsWith(seqDigits) || tail.endsWith(`-${seqDigits}`) || tail.endsWith(`-0${seqDigits}`);
        };

        // Exact or word-boundary prefix name match on active orders
        const exact = activeOrders.filter((o) => {
          if (!matchSeq(o)) return false;
          const on = normalizePersonName(o.nama_pasien || '');
          return on === namePart || on.startsWith(`${namePart} `) || (on.length >= 4 && namePart.startsWith(`${on} `));
        });
        if (exact.length === 1) {
          return { order: exact[0] };
        }

        // Safe fuzzy match ONLY when sequence digits are present and 1 clear winner exists
        if (exact.length === 0 && seqDigits) {
          const maxDist = namePart.length >= 14 ? 3 : 2;
          const scored = activeOrders
            .filter(matchSeq)
            .map((o) => ({ order: o, ...comparePersonNames(namePart, o.nama_pasien || '') }))
            .filter((x) => x.similarity >= 0.8 && x.distance <= maxDist)
            .sort((a, b) => b.similarity - a.similarity || a.distance - b.distance);

          if (scored.length === 1 || (scored.length > 1 && scored[0].similarity - scored[1].similarity >= 0.12)) {
            return {
              order: scored[0].order,
              fuzzyMatchNote: `Cocok fuzzy (alat: "${cleanId}" -> LIS Umum: "${scored[0].order.nama_pasien}" / ${scored[0].order.no_lab}), cek manual`,
            };
          }
        }
      }
    }

    return null;
  }

  private findMatchingOrderItem(
    item: NormalizedResultItem,
    orderItems: Base44OrderItem[],
    glucosePhase?: 'GDP' | 'G2PP' | 'GDS'
  ): Base44OrderItem | undefined {
    const candidates = new Set<string>([
      item.lisCode.trim().toUpperCase(),
      item.rawCode.trim().toUpperCase(),
      ...(item.lisCodeAliases ?? []).map((a) => a.trim().toUpperCase()),
    ]);
    // Respect explicit glucose phase tag in Sample ID (e.g. "2PP"/"2JPP" -> G2PP, "GDP"/"PUASA" -> GDP)
    if (glucosePhase && (candidates.has('GDS') || candidates.has('GDP') || candidates.has('G2PP') || candidates.has('GLU'))) {
      const exactPhase = orderItems.find((oi) => oi.test_kode.trim().toUpperCase() === glucosePhase);
      if (exactPhase) return exactPhase;
    }
    return orderItems.find((oi) => candidates.has(oi.test_kode.trim().toUpperCase()));
  }

  private async deliverToBase44(
    msg: NormalizedLabMessage,
    target: GeneralLisTargetConfig = this.getGeneralLisTarget(),
    allowNameFallback = false
  ): Promise<void> {
    const baseUrl = target.apiBaseUrl;
    const apiKey = target.apiKey;
    const operatorEmail = target.bridgeOperatorEmail ?? this.cfg.bridgeOperatorEmail ?? 'bridge@labkes-pwk.local';

    if (!baseUrl) {
      throw new Error('base44ApiBaseUrl / generalLis.apiBaseUrl belum dikonfigurasi di config/instruments.json');
    }

    const found = await this.findBase44OrderBySampleId(msg.sampleId, target, allowNameFallback);
    if (!found) {
      throw new Error(`Order/Specimen dengan barcode/no_lab '${msg.sampleId}' tidak ditemukan di LIS Umum`);
    }
    const { order, fuzzyMatchNote } = found;

    const oiRes = await this.fetchJson(
      this.base44Url('OrderItem', undefined, { order_id: order.id }, baseUrl),
      { method: 'GET' },
      apiKey
    );
    const orderItems = extractList<Base44OrderItem>(oiRes.json);

    const existingRes = await this.fetchJson(
      this.base44Url('Result', undefined, { order_id: order.id }, baseUrl),
      { method: 'GET' },
      apiKey
    );
    const existingResults = extractList<Base44Result>(existingRes.json);
    const existingByOrderItemId = new Map(existingResults.map((r) => [r.order_item_id, r]));

    const isHematology = HEMATOLOGY_DRIVERS.has(msg.driver);
    const hemSummary = isHematology ? extractHematologyRowFromMessage(msg).row : null;
    const hasNormalized5PartDiff = Boolean(
      hemSummary && hemSummary.diffValues.neutrofilSegmen !== null && hemSummary.diffValues.basofil !== null
    );
    const hasComputedDiff = Boolean(
      hemSummary && HEMATOLOGY_DIFF_PARAMS.some((dp) => hemSummary.diffValues[dp.key] !== null)
    );

    let writtenCount = 0;
    let skippedLockedCount = 0;
    const writtenOrderItemIds = new Set<string>();
    const nowIso = new Date().toISOString();
    const { glucosePhase } = parseNameAndSeqSampleId(msg.sampleId);

    for (const item of msg.items) {
      if (item.valueType === 'graphic' || item.valueType === 'flag') continue;

      const matchedOi = this.findMatchingOrderItem(item, orderItems, glucosePhase);
      if (!matchedOi) continue;

      // For all hematology analyzers:
      // - 5-part (Sysmex XN-330 & Mindray BC-5150): normalized 100%-total 6-part diff count is written below.
      // - 3-part (Mindray BC-30 / BC-20s): CBC only; skip diff count fields so all 6 are filled manually.
      if (isHematology && GENERAL_LIS_DIFF_CODE_SET.has(matchedOi.test_kode.trim().toUpperCase())) {
        continue;
      }

      // Skip invalid analyzer markers ("*****" or "+++++") and strip leading flag prefixes ("RH 16.6")
      const parsedVal = parseAnalyzerValue(item.value);
      if (parsedVal.invalidMarker) continue;
      const cleanedValue = parsedVal.displayText ?? item.value;

      const existing = existingByOrderItemId.get(matchedOi.id);
      // Clinical safety: NEVER overwrite verified or validated lab results
      if (existing && (existing.status === 'diverifikasi' || existing.status === 'divalidasi')) {
        skippedLockedCount += 1;
        continue;
      }

      const b44Flag = mapToBase44Flag(item.abnormalFlag ?? parsedVal.extractedFlag);
      const isKritis = b44Flag === 'kritis' || b44Flag === 'LL' || b44Flag === 'HH';
      const numericVal = parseNumericValue(cleanedValue);
      const noteParts: string[] = [];
      if (fuzzyMatchNote) noteParts.push(fuzzyMatchNote);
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
        nilai_teks: cleanedValue,
        satuan: item.unit ?? '',
        flag: b44Flag,
        is_kritis: isKritis,
        alat: msg.instrumentName,
        lot_reagen: msg.deviceMetadata.lotNo ?? undefined,
        catatan: noteParts.length > 0 ? noteParts.join(' | ') : undefined,
        pemeriksa_email: operatorEmail,
        waktu_hasil: nowIso,
        status: 'diperiksa',
        versi: existing?.versi ?? 1,
      };
      if (numericVal !== undefined) {
        resultPayload.nilai_angka = numericVal;
      }

      if (existing) {
        await this.fetchJson(
          this.base44Url('Result', existing.id, undefined, baseUrl),
          { method: 'PUT', body: resultPayload },
          apiKey
        );
      } else {
        await this.fetchJson(
          this.base44Url('Result', undefined, undefined, baseUrl),
          { method: 'POST', body: resultPayload },
          apiKey
        );
      }

      if (!matchedOi.status || matchedOi.status === 'menunggu') {
        await this.fetchJson(
          this.base44Url('OrderItem', matchedOi.id, undefined, baseUrl),
          { method: 'PUT', body: { status: 'diperiksa' } },
          apiKey
        );
      }

      writtenOrderItemIds.add(matchedOi.id);
      writtenCount += 1;
    }

    // Write diff count parameters for hematology analyzers:
    // - 5-part (Sysmex XN-330 & Mindray BC-5150): all 6 parameters normalized to 100% (including DIFF-BAT)
    // - 3-part (Mindray BC-30 / BC-20s): DIFF-NEU from GRAN% (and DIFF-LIM if not already written directly)
    if (isHematology && hemSummary) {
      for (const dp of HEMATOLOGY_DIFF_PARAMS) {
        const diffVal = hemSummary.diffValues[dp.key];
        if (diffVal === null || diffVal === undefined) continue;
        const targetKode = GENERAL_LIS_DIFF_KODES[dp.key];
        const matchedOi = orderItems.find((oi) => oi.test_kode.trim().toUpperCase() === targetKode);
        if (!matchedOi || writtenOrderItemIds.has(matchedOi.id)) continue;

        const existing = existingByOrderItemId.get(matchedOi.id);
        if (existing && (existing.status === 'diverifikasi' || existing.status === 'divalidasi')) {
          skippedLockedCount += 1;
          continue;
        }

        const flag: Base44Flag = diffVal < dp.normalMin ? 'L' : diffVal > dp.normalMax ? 'H' : 'N';
        const noteParts: string[] = [hasNormalized5PartDiff ? 'Diff 100%' : 'Diff 3-part'];
        if (fuzzyMatchNote) noteParts.push(fuzzyMatchNote);

        const resultPayload: Record<string, unknown> = {
          order_item_id: matchedOi.id,
          order_id: order.id,
          patient_id: order.patient_id,
          no_lab: order.no_lab,
          test_kode: matchedOi.test_kode,
          test_nama: matchedOi.test_nama,
          bagian: matchedOi.bagian,
          nilai_angka: diffVal,
          nilai_teks: String(diffVal),
          satuan: '%',
          flag,
          is_kritis: false,
          alat: msg.instrumentName,
          catatan: noteParts.join(' | '),
          pemeriksa_email: operatorEmail,
          waktu_hasil: nowIso,
          status: 'diperiksa',
          versi: existing?.versi ?? 1,
        };

        if (existing) {
          await this.fetchJson(
            this.base44Url('Result', existing.id, undefined, baseUrl),
            { method: 'PUT', body: resultPayload },
            apiKey
          );
        } else {
          await this.fetchJson(
            this.base44Url('Result', undefined, undefined, baseUrl),
            { method: 'POST', body: resultPayload },
            apiKey
          );
        }

        if (!matchedOi.status || matchedOi.status === 'menunggu') {
          await this.fetchJson(
            this.base44Url('OrderItem', matchedOi.id, undefined, baseUrl),
            { method: 'PUT', body: { status: 'diperiksa' } },
            apiKey
          );
        }

        writtenCount += 1;
      }
    }

    if (writtenCount === 0 && skippedLockedCount === 0) {
      throw new Error(
        `Order '${order.no_lab}' ditemukan, tetapi tidak ada kode tes yang cocok dengan OrderItem di LIS Umum (cek config/test-mappings.json)`
      );
    }

    if (writtenCount > 0 && (order.status === 'diterima' || order.status === 'sampling' || order.status === 'terdaftar')) {
      await this.fetchJson(
        this.base44Url('Order', order.id, undefined, baseUrl),
        { method: 'PUT', body: { status: 'diperiksa' } },
        apiKey
      );
    }
  }

  private extractUa600MeasurementDateIso(msg: NormalizedLabMessage): string {
    const measured = (msg.deviceMetadata.measuredAt ?? '').trim();
    const m = /^(\d{4})[-/](\d{2})[-/](\d{2})/.exec(measured);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    return wib.toISOString().slice(0, 10);
  }

  private parseUa600NumericSequence(sampleId: string): {
    seqNum: number;
    targetHint: 'both' | 'general' | 'mcuhaji';
  } | null {
    const clean = sampleId.trim();
    if (!/^\d{1,6}$/.test(clean)) return null;
    const rawNum = Number(clean);
    if (!Number.isFinite(rawNum) || rawNum <= 0) return null;
    // Lab convention on Mindray UA-600T:
    // - 2 digits (e.g. "01".."99") -> LIS Umum (LK-YYMMDD-0001)
    // - 3 digits (e.g. "001".."999") -> MCU Haji (MCU-1448-DDMM-001)
    if (clean.length === 2) {
      return { seqNum: rawNum, targetHint: 'general' };
    }
    if (clean.length === 3) {
      return { seqNum: rawNum, targetHint: 'mcuhaji' };
    }
    // Optional 6-digit prefix convention when UA-600T auto-pads to 6 digits:
    // 100001..109999 -> LIS Umum (LK-...-0001), 200001..209999 -> MCU Haji (MCU-...-001)
    if (clean.length === 6 && clean.startsWith('10') && rawNum > 100000) {
      return { seqNum: rawNum - 100000, targetHint: 'general' };
    }
    if (clean.length === 6 && clean.startsWith('20') && rawNum > 200000) {
      return { seqNum: rawNum - 200000, targetHint: 'mcuhaji' };
    }
    if (rawNum <= 9999) {
      return { seqNum: rawNum, targetHint: 'both' };
    }
    return null;
  }

  private async findGeneralLisCandidatesByDailySeqAndKodes(
    seqNum: number,
    dateIso: string,
    requiredKodes: Set<string>,
    target: GeneralLisTargetConfig
  ): Promise<Array<{ noLab: string; patientName: string }>> {
    if (!target.apiBaseUrl || seqNum <= 0) return [];
    const seq3 = String(seqNum).padStart(3, '0');
    const seq4 = String(seqNum).padStart(4, '0');

    const ordRes = await this.fetchJson(
      this.base44Url('Order', undefined, { tgl_order: dateIso }, target.apiBaseUrl, 200),
      { method: 'GET' },
      target.apiKey
    );
    const matchingOrders = extractList<Base44Order>(ordRes.json).filter((o) => {
      if (o.status === 'batal' || o.status === 'diserahkan') return false;
      const noLab = (o.no_lab ?? '').trim();
      return noLab.endsWith(`-${seq4}`) || noLab.endsWith(`-${seq3}`);
    });

    const out: Array<{ noLab: string; patientName: string }> = [];
    for (const ord of matchingOrders) {
      const oiRes = await this.fetchJson(
        this.base44Url('OrderItem', undefined, { order_id: ord.id }, target.apiBaseUrl, 100),
        { method: 'GET' },
        target.apiKey
      );
      const items = extractList<Base44OrderItem>(oiRes.json);
      if (items.some((oi) => requiredKodes.has((oi.test_kode ?? '').trim().toUpperCase()))) {
        out.push({ noLab: ord.no_lab, patientName: ord.nama_pasien || ord.no_lab });
      }
    }
    return out;
  }

  /**
   * Resolves numeric-only Sample IDs from Mindray UA-600T (Urinalisis) and Caretium XC-A30 (LED/ESR)
   * against today's orders/registrations ending with `-0001` (LIS Umum) or `-001` (MCU Haji):
   * - 2 digits ("01") -> LIS Umum
   * - 3 digits ("001") -> MCU Haji
   * - 1 digit ("1") or 6 digits ("000001") -> searches both with strict 1-patient collision guard.
   */
  private async deliverUa600NumericSequence(
    msg: NormalizedLabMessage,
    mode: 'dual' | 'base44' | 'mcuhaji'
  ): Promise<boolean> {
    const isUa600 = msg.driver === 'mindray-ua600';
    const isXca30 = msg.driver === 'caretium-xca30';
    if (!isUa600 && !isXca30) return false;

    const parsed = this.parseUa600NumericSequence(msg.sampleId);
    if (!parsed) return false;

    const { seqNum, targetHint } = parsed;
    const dateIso = this.extractUa600MeasurementDateIso(msg);
    const seq3 = String(seqNum).padStart(3, '0');
    const seq4 = String(seqNum).padStart(4, '0');
    const generalTarget = this.getGeneralLisTarget();

    const generalKodes = isUa600
      ? new Set(['U-LEU', 'U-NIT', 'U-PH', 'U-URO', 'U-PROT', 'U-BLD', 'U-GLU', 'U-BJ', 'U-KET', 'U-BIL'])
      : new Set(['LED', 'ESR']);
    const mcuKodes = isUa600
      ? new Set([
          'URI-004', 'URI-005', 'URI-006', 'URI-007', 'URI-008',
          'URI-009', 'URI-010', 'URI-011', 'URI-012', 'URI-013',
          'U-LEU', 'U-NIT', 'U-PH', 'U-URO', 'U-PROT', 'U-BLD', 'U-GLU', 'U-BJ', 'U-KET', 'U-BIL',
        ])
      : new Set(['HEM-012', 'LED', 'ESR']);
    const panelLabel = isUa600 ? 'Urinalisis' : 'LED';
    const alatTag = isUa600 ? 'UA-600T' : 'XC-A30';

    const searchGeneral =
      (mode === 'base44' || (mode === 'dual' && targetHint !== 'mcuhaji')) && Boolean(generalTarget.apiBaseUrl);
    const searchMcu =
      (mode === 'mcuhaji' || (mode === 'dual' && targetHint !== 'general')) && Boolean(this.cfg.base44ApiBaseUrl);

    const [genCandidates, mcuCandidates] = await Promise.all([
      searchGeneral
        ? this.findGeneralLisCandidatesByDailySeqAndKodes(seqNum, dateIso, generalKodes, generalTarget)
        : Promise.resolve([]),
      searchMcu
        ? this.mcuHaji.findCandidatesByDailySeqAndKodes(this.cfg, seqNum, dateIso, mcuKodes, (url, init) =>
            this.fetchJson(url, init, this.cfg.apiKey)
          )
        : Promise.resolve([]),
    ]);

    const allCandidates: Array<{ target: 'general' | 'mcuhaji'; code: string; name: string }> = [
      ...genCandidates.map((c) => ({ target: 'general' as const, code: c.noLab, name: c.patientName })),
      ...mcuCandidates.map((c) => ({ target: 'mcuhaji' as const, code: c.nomorRegistrasi, name: c.patientName })),
    ];

    if (allCandidates.length === 0) {
      throw new Error(
        `Nomor urut ${alatTag} '${msg.sampleId}' (tgl ${dateIso}) tidak cocok dengan pasien ${panelLabel} di LIS Umum (LK-...-${seq4}) maupun MCU Haji (MCU-...-${seq3}). Gunakan tombol Koreksi ID.`
      );
    }

    if (allCandidates.length > 1) {
      const desc = allCandidates.map((c) => `${c.code} (${c.name})`).join(' dan ');
      throw new Error(
        `Nomor urut ${alatTag} '${msg.sampleId}' cocok ke ${allCandidates.length} pasien ${panelLabel} hari ini: ${desc}. Gunakan tombol Koreksi ID di dashboard (atau 2 digit utk LIS Umum / 3 digit utk MCU Haji) agar tidak tertukar.`
      );
    }

    const winner = allCandidates[0];
    const resolvedMsg: NormalizedLabMessage = {
      ...msg,
      sampleId: winner.code,
      comments: [
        ...msg.comments,
        `Auto-cocok nomor urut ${alatTag} '${msg.sampleId}' -> ${winner.code} (cek manual)`,
      ],
    };

    if (winner.target === 'general') {
      await this.deliverToBase44(resolvedMsg, generalTarget, false);
    } else {
      await this.mcuHaji.deliverMessage(this.cfg, resolvedMsg, (url, init) =>
        this.fetchJson(url, init, this.cfg.apiKey)
      );
    }
    return true;
  }

  private async deliverDual(msg: NormalizedLabMessage): Promise<void> {
    const cleanId = msg.sampleId.trim();
    const generalTarget = this.getGeneralLisTarget();

    // 0. Mindray UA-600T numeric-only Sample ID (e.g. "000001") -> match today's tail sequence across LIS Umum & MCU Haji
    if (await this.deliverUa600NumericSequence(msg, 'dual')) {
      return;
    }

    // 1. Explicit General LIS prefix (e.g. LK-261213-0002 or LK-261213-0002-DAR) -> General LIS only
    if (/^LK-/i.test(cleanId)) {
      await this.deliverToBase44(msg, generalTarget, false);
      return;
    }

    // 2. Explicit or compact MCU Haji prefix (e.g. MCU-1448-1112-003, PM-1448-..., 14481812018, 448-1812-018) -> MCU Haji Base44 only
    if (/^(MCU|PM)-/i.test(cleanId) || parseCompactMcuHajiSampleId(cleanId)) {
      await this.mcuHaji.deliverMessage(this.cfg, msg, (url, init) => this.fetchJson(url, init, this.cfg.apiKey));
      return;
    }

    // 2b. Barcode label ringkas LIS Umum (mis. 261217000201) -> LIS Umum
    //     Bila tidak ditemukan di LIS Umum, lanjut ke jalur lama di bawah (tanpa mengubah perilaku lama).
    if (generalTarget.apiBaseUrl && parseCompactLisSampleId(cleanId)) {
      try {
        await this.deliverToBase44(msg, generalTarget, false);
        return;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        if (!/tidak ditemukan/i.test(errMsg)) throw err;
      }
    }

    // 3. Unprefixed manual Sample ID (e.g. "HERI WURYANTO 003" or "SYAKIRA H" or "M AJI PRASETYO 002"):
    //    Try MCU Haji Base44 first; if not found there, automatically fallback to General LIS (lis.labkespurwakarta.com).
    try {
      await this.mcuHaji.deliverMessage(this.cfg, msg, (url, init) => this.fetchJson(url, init, this.cfg.apiKey));
      return;
    } catch (mcuErr) {
      const mcuMsg = mcuErr instanceof Error ? mcuErr.message : String(mcuErr);
      const isNotFound = /tidak ditemukan/i.test(mcuMsg);
      if (!isNotFound || !generalTarget.apiBaseUrl) {
        throw mcuErr;
      }
      try {
        await this.deliverToBase44(msg, generalTarget, true);
        return;
      } catch (genErr) {
        const genMsg = genErr instanceof Error ? genErr.message : String(genErr);
        if (/tidak ditemukan/i.test(genMsg)) {
          throw new Error(
            `Sample '${cleanId}' tidak ditemukan di MCU Haji maupun LIS Umum (${generalTarget.apiBaseUrl}). Gunakan tombol Koreksi ID dengan awalan MCU-... atau LK-...`
          );
        }
        throw genErr;
      }
    }
  }

  private async deliverOne(outboxId: number, currentAttempts: number, payloadJson: string): Promise<void> {
    try {
      const msg = JSON.parse(payloadJson) as NormalizedLabMessage;
      if (msg.isQc) {
        if (this.cfg.mode === 'dual' || this.cfg.mode === 'base44') {
          const target = this.getGeneralLisTarget();
          await deliverQcToGeneralLis(msg, target, (url, init) =>
            this.fetchJson(url, init, target.apiKey)
          );
        } else if (this.cfg.mode === 'generic-http' && this.cfg.resultEndpointUrl) {
          await this.fetchJson(this.cfg.resultEndpointUrl, {
            method: 'POST',
            body: msg,
          });
        }
        this.store.markOutboxSent(outboxId);
        return;
      }

      if (this.cfg.mode === 'dual') {
        await this.deliverDual(msg);
      } else if (this.cfg.mode === 'mcuhaji') {
        if (!(await this.deliverUa600NumericSequence(msg, 'mcuhaji'))) {
          await this.mcuHaji.deliverMessage(this.cfg, msg, (url, init) => this.fetchJson(url, init));
        }
      } else if (this.cfg.mode === 'base44') {
        if (!(await this.deliverUa600NumericSequence(msg, 'base44'))) {
          await this.deliverToBase44(msg);
        }
      } else {
        if (!this.cfg.resultEndpointUrl) return;
        await this.fetchJson(this.cfg.resultEndpointUrl, {
          method: 'POST',
          body: msg,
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
    const hasAnyChannelNo = Object.values(table).some((e) => Boolean(e.channelNo?.trim()));

    for (const [instrumentCode, entry] of Object.entries(table)) {
      const aliases = (entry.lisCodeAliases ?? []).map((a) => a.trim().toUpperCase());
      const matched =
        entry.lisCode.trim().toUpperCase() === target ||
        aliases.includes(target) ||
        instrumentCode.trim().toUpperCase() === target;
      if (!matched) continue;

      if (hasAnyChannelNo) {
        if (entry.channelNo?.trim()) {
          return entry.channelNo.trim();
        }
        continue;
      }
      return instrumentCode;
    }
    return null;
  }

  private mapLisCodesToInstrumentTests(driver: DriverType, lisCodes: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const code of lisCodes) {
      const mappedCode = this.reverseMapLisCodeToInstrument(driver, code);
      if (mappedCode && !seen.has(mappedCode)) {
        seen.add(mappedCode);
        out.push(mappedCode);
      }
    }
    return out;
  }

  private async lookupGeneralLisOrder(sampleId: string, driver: DriverType): Promise<LisOrderInfo | null> {
    try {
      const target = this.getGeneralLisTarget();
      if (!target.apiBaseUrl) return null;
      const found = await this.findBase44OrderBySampleId(sampleId, target, false);
      if (!found) return null;
      const { order, specimen } = found;

      const oiRes = await this.fetchJson(
        this.base44Url('OrderItem', undefined, { order_id: order.id }, target.apiBaseUrl),
        { method: 'GET' },
        target.apiKey
      );
      const orderItems = extractList<Base44OrderItem>(oiRes.json);
      const pendingItems = orderItems.filter((oi) => !oi.status || oi.status === 'menunggu');

      const instrumentTests = this.mapLisCodesToInstrumentTests(
        driver,
        pendingItems.map((oi) => oi.test_kode)
      );
      const isChemistryDriver = driver === 'diasys-r910' || driver === 'mindray-bs-chem';
      // For chemistry analyzers (DiaSys R910, Mindray BS-240), return null if no mapped chemistry tests exist.
      // For Hematology analyzers (Mindray BC-20s/30s ORM^O01), return patient demographics whenever Order exists.
      if (instrumentTests.length === 0 && isChemistryDriver) return null;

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

  private async lookupMcuHajiOrder(sampleId: string, driver: DriverType): Promise<LisOrderInfo | null> {
    try {
      if (!this.cfg.base44ApiBaseUrl) return null;
      const mcuOrder = await this.mcuHaji.lookupOrderForSample(this.cfg, sampleId, (url, init) =>
        this.fetchJson(url, init, this.cfg.apiKey)
      );
      if (!mcuOrder) return null;

      const instrumentTests = this.mapLisCodesToInstrumentTests(driver, mcuOrder.lisTestCodes);
      const isChemistryDriver = driver === 'diasys-r910' || driver === 'mindray-bs-chem';
      if (instrumentTests.length === 0 && isChemistryDriver) return null;

      return {
        sampleId: mcuOrder.sampleId,
        patientId: mcuOrder.patientId,
        patientFirstName: mcuOrder.patientFirstName,
        patientLastName: mcuOrder.patientLastName,
        patientDob: mcuOrder.patientDob,
        patientGender: mcuOrder.patientGender,
        sampleType: mcuOrder.sampleType,
        priority: mcuOrder.priority ?? 'R',
        tests: instrumentTests,
      };
    } catch {
      return null;
    }
  }

  /**
   * Looks up pending test orders for a barcode (used by Mindray BS-240 QRY^Q02, DiaSys R910 IDEE, Mindray BC ORM^O01).
   * 1. Checks local SQLite `pending_orders` table first.
   * 2. In `dual` mode: routes `LK-*` to LIS Umum, `MCU-*`/`PM-*` to MCU Haji Base44, or tries LIS Umum then MCU Haji.
   * 3. In `base44` / `mcuhaji` mode: queries the configured LIS target.
   * 4. In `generic-http` mode: calls GET `<orderQueryEndpointUrl>/<sampleId>`.
   */
  async lookupOrderForSample(sampleId: string, driver: DriverType = 'diasys-r910'): Promise<LisOrderInfo | null> {
    const cleanId = sampleId.trim();
    if (!cleanId) return null;

    const local = this.store.getPendingOrder(cleanId);
    if (local) return local;

    if (this.cfg.mode === 'dual') {
      if (/^LK-/i.test(cleanId)) {
        return this.lookupGeneralLisOrder(cleanId, driver);
      }
      if (/^(MCU|PM)-/i.test(cleanId) || parseCompactMcuHajiSampleId(cleanId)) {
        return this.lookupMcuHajiOrder(cleanId, driver);
      }
      const fromGeneral = await this.lookupGeneralLisOrder(cleanId, driver);
      if (fromGeneral) return fromGeneral;
      return this.lookupMcuHajiOrder(cleanId, driver);
    }

    if (this.cfg.mode === 'base44') {
      return this.lookupGeneralLisOrder(cleanId, driver);
    }

    if (this.cfg.mode === 'mcuhaji') {
      return this.lookupMcuHajiOrder(cleanId, driver);
    }

    const baseUrl = this.cfg.orderQueryEndpointUrl;
    if (!baseUrl) return null;

    try {
      const targetUrl = `${baseUrl.replace(/\/$/, '')}/${encodeURIComponent(cleanId)}`;
      const res = await this.fetchJson(targetUrl, { method: 'GET' });
      return (res.json as LisOrderInfo | null) ?? null;
    } catch {
      return null;
    }
  }

  private parseHl7DateToIso(hl7Date?: string): string {
    const cleaned = (hl7Date ?? '').replace(/\D/g, '');
    if (cleaned.length >= 8) {
      return `${cleaned.slice(0, 4)}-${cleaned.slice(4, 6)}-${cleaned.slice(6, 8)}`;
    }
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  private async lookupGeneralLisOrdersInRange(
    startDateIso: string,
    endDateIso: string,
    driver: DriverType
  ): Promise<LisOrderInfo[]> {
    try {
      const target = this.getGeneralLisTarget();
      if (!target.apiBaseUrl) return [];
      const query = startDateIso === endDateIso ? { tgl_order: startDateIso } : {};
      const ordRes = await this.fetchJson(
        this.base44Url('Order', undefined, query, target.apiBaseUrl, 100),
        { method: 'GET' },
        target.apiKey
      );
      const orders = extractList<Base44Order>(ordRes.json).filter((o) => {
        if (o.status === 'batal' || o.status === 'diserahkan') return false;
        const dt = (o.tgl_order ?? o.created_date ?? '').slice(0, 10);
        if (dt && (dt < startDateIso || dt > endDateIso)) return false;
        return Boolean(o.id && o.no_lab);
      });

      const isChemistryDriver = driver === 'diasys-r910' || driver === 'mindray-bs-chem';
      const results: LisOrderInfo[] = [];

      for (let i = 0; i < orders.length; i += 5) {
        const batch = orders.slice(i, i + 5);
        const batchRes = await Promise.all(
          batch.map(async (order) => {
            try {
              const [oiRes, spRes] = await Promise.all([
                this.fetchJson(
                  this.base44Url('OrderItem', undefined, { order_id: order.id }, target.apiBaseUrl, 100),
                  { method: 'GET' },
                  target.apiKey
                ),
                this.fetchJson(
                  this.base44Url('Specimen', undefined, { order_id: order.id }, target.apiBaseUrl, 20),
                  { method: 'GET' },
                  target.apiKey
                ),
              ]);
              const orderItems = extractList<Base44OrderItem>(oiRes.json);
              const pendingItems = orderItems.filter((oi) => !oi.status || oi.status === 'menunggu');
              const instrumentTests = this.mapLisCodesToInstrumentTests(
                driver,
                pendingItems.map((oi) => oi.test_kode)
              );
              if (instrumentTests.length === 0 && isChemistryDriver) return null;

              const specimens = extractList<Base44Specimen>(spRes.json);
              const preferredSpec =
                specimens.find((s) => /serum|kimia|srm|sst/i.test(`${s.jenis_spesimen ?? ''} ${s.barcode ?? ''}`)) ??
                specimens[0];
              const barcode = preferredSpec?.barcode || order.no_lab;

              const nameParts = (order.nama_pasien ?? '').trim().split(/\s+/);
              const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : nameParts[0] ?? '';
              const firstName = nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : '';

              return {
                sampleId: barcode,
                patientId: order.patient_id,
                patientLastName: lastName,
                patientFirstName: firstName,
                patientDob: order.tgl_lahir ? order.tgl_lahir.replace(/-/g, '') : undefined,
                patientGender: order.jenis_kelamin === 'L' ? 'M' : order.jenis_kelamin === 'P' ? 'F' : 'U',
                sampleType: mapSpecimenToR910Code(preferredSpec?.jenis_spesimen ?? pendingItems[0]?.jenis_spesimen),
                priority: order.prioritas === 'cito' ? 'S' : 'R',
                tests: instrumentTests,
              } satisfies LisOrderInfo;
            } catch {
              return null;
            }
          })
        );
        for (const r of batchRes) {
          if (r) results.push(r);
        }
      }

      return results;
    } catch {
      return [];
    }
  }

  private async lookupMcuHajiOrdersInRange(
    startDateIso: string,
    endDateIso: string,
    driver: DriverType
  ): Promise<LisOrderInfo[]> {
    try {
      if (!this.cfg.base44ApiBaseUrl) return [];
      const mcuOrders = await this.mcuHaji.lookupPendingOrdersInRange(
        this.cfg,
        startDateIso,
        endDateIso,
        (url, init) => this.fetchJson(url, init, this.cfg.apiKey)
      );
      const isChemistryDriver = driver === 'diasys-r910' || driver === 'mindray-bs-chem';
      const out: LisOrderInfo[] = [];
      for (const m of mcuOrders) {
        const instrumentTests = this.mapLisCodesToInstrumentTests(driver, m.lisTestCodes);
        if (instrumentTests.length === 0 && isChemistryDriver) continue;
        out.push({
          sampleId: m.sampleId,
          patientId: m.patientId,
          patientFirstName: m.patientFirstName,
          patientLastName: m.patientLastName,
          patientDob: m.patientDob,
          patientGender: m.patientGender,
          sampleType: m.sampleType,
          priority: m.priority ?? 'R',
          tests: instrumentTests,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * Lists pending orders in a date/time range from LIS Umum and/or MCU Haji
   * (used for Mindray BS-240 Group Download `QRY^Q02` by test time).
   */
  async lookupPendingOrdersInRange(
    startTimeHl7: string | undefined,
    endTimeHl7: string | undefined,
    driver: DriverType = 'mindray-bs-chem'
  ): Promise<LisOrderInfo[]> {
    const startIso = this.parseHl7DateToIso(startTimeHl7);
    const endIso = endTimeHl7 ? this.parseHl7DateToIso(endTimeHl7) : startIso;
    const [fromIso, toIso] = startIso <= endIso ? [startIso, endIso] : [endIso, startIso];

    if (this.cfg.mode === 'dual') {
      const [genOrders, mcuOrders] = await Promise.all([
        this.lookupGeneralLisOrdersInRange(fromIso, toIso, driver),
        this.lookupMcuHajiOrdersInRange(fromIso, toIso, driver),
      ]);
      return [...genOrders, ...mcuOrders];
    }
    if (this.cfg.mode === 'base44') {
      return this.lookupGeneralLisOrdersInRange(fromIso, toIso, driver);
    }
    if (this.cfg.mode === 'mcuhaji') {
      return this.lookupMcuHajiOrdersInRange(fromIso, toIso, driver);
    }
    return [];
  }

  async enqueueAndTrySend(msg: NormalizedLabMessage): Promise<{ resultId: number; outboxId: number }> {
    const classification = classifySampleForHematology(msg.sampleId, msg.patientName, msg.isQc);
    const isBackground = classification.skip && classification.kind === 'background';
    const shouldForwardQc = this.cfg.forwardQcResults && !isBackground;
    const saved = this.store.saveLabResult(msg, shouldForwardQc);
    void this.flushOnce();
    return saved;
  }
}
