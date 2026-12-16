import type {
  GeneralLisTargetConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
} from '../types.ts';
import { classifySampleForHematology, parseAnalyzerValue } from './hematology-rules.ts';

export interface GeneralLisQcMaterial {
  id: string;
  nama_bahan: string;
  produsen?: string;
  level: '1' | '2' | '3' | string;
  lot: string;
  tgl_kedaluwarsa?: string;
  test_kode: string;
  alat?: string;
  mean_target: number;
  sd_target: number;
  mean_lab?: number | null;
  sd_lab?: number | null;
  status_lot?: 'baseline' | 'aktif' | 'selesai' | string;
  is_deleted?: boolean;
}

export interface GeneralLisQcRun {
  id?: string;
  qc_material_id: string;
  test_kode: string;
  alat?: string;
  level?: string;
  nilai: number;
  waktu: string;
  tanggal: string;
  petugas_email?: string;
  zscore?: number;
  aturan_dilanggar?: string[];
  status: 'diterima' | 'peringatan' | 'ditolak';
  catatan?: string;
  is_deleted?: boolean;
}

export type QcFetchFn = (
  url: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }
) => Promise<{ status: number; json: unknown }>;

const ATURAN_DITOLAK = new Set(['1-3s', '2-2s', 'R-4s']);

function roundTo(v: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(v * factor) / factor;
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

function todayJakartaYmd(date = new Date()): string {
  // Asia/Jakarta is UTC+7 year-round (no DST)
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return wib.toISOString().slice(0, 10);
}

function computeMeanSd(values: number[]): { n: number; mean: number | null; sd: number | null } {
  const xs = values.filter((v) => Number.isFinite(v));
  const n = xs.length;
  if (!n) return { n: 0, mean: null, sd: null };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd =
    n > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
  return { n, mean, sd };
}

/**
 * Normalizes analyzer QC level indicators to LIS Labkes Purwakarta's enum: "1" (Low), "2" (Normal/Medium), "3" (High).
 */
export function normalizeQcLevel(
  rawLevel?: string,
  sampleId?: string,
  patientName?: string
): '1' | '2' | '3' | undefined {
  const checkToken = (raw?: string): '1' | '2' | '3' | undefined => {
    const s = (raw ?? '').trim().toUpperCase();
    if (!s) return undefined;
    if (s === '1' || s === 'L' || s === 'LOW' || s === 'L1' || s === 'LV1' || s === 'LVL1' || s === 'LEVEL 1' || s === 'LEVEL1' || s === 'QC1') {
      return '1';
    }
    if (
      s === '2' ||
      s === 'M' ||
      s === 'N' ||
      s === 'MED' ||
      s === 'MEDIUM' ||
      s === 'NORM' ||
      s === 'NORMAL' ||
      s === 'L2' ||
      s === 'LV2' ||
      s === 'LVL2' ||
      s === 'LEVEL 2' ||
      s === 'LEVEL2' ||
      s === 'QC2'
    ) {
      return '2';
    }
    if (s === '3' || s === 'H' || s === 'HIGH' || s === 'L3' || s === 'LV3' || s === 'LVL3' || s === 'LEVEL 3' || s === 'LEVEL3' || s === 'QC3') {
      return '3';
    }
    return undefined;
  };

  const direct = checkToken(rawLevel);
  if (direct) return direct;

  const combined = `${rawLevel ?? ''} ${sampleId ?? ''} ${patientName ?? ''}`.trim().toUpperCase();
  if (!combined) return undefined;

  if (/\b(LEVEL\s*1|LVL?\s*1|L1|LOW|QC[-_\s]?1|QC[-_\s]?L)\b/.test(combined)) return '1';
  if (/\b(LEVEL\s*2|LVL?\s*2|L2|NORM(?:AL)?|MED(?:IUM)?|QC[-_\s]?2|QC[-_\s]?[NM])\b/.test(combined)) return '2';
  if (/\b(LEVEL\s*3|LVL?\s*3|L3|HIGH|QC[-_\s]?3|QC[-_\s]?H)\b/.test(combined)) return '3';

  // Sysmex / Mindray lot-style IDs like "QC-61041101" / "QC-61041102" / "QC-61041103"
  const tailMatch = /(?:^|[-_\s])QC[-_]?\d{4,}(0[123])$/i.exec(combined);
  if (tailMatch) {
    if (tailMatch[1] === '01') return '1';
    if (tailMatch[1] === '02') return '2';
    if (tailMatch[1] === '03') return '3';
  }

  // Trailing L / M / N / H suffix on lot IDs (e.g. "BC5D2601L", "BC5D2601N", "BC5D2601H")
  const suffixMatch = /\d([LMNH])$/.exec((sampleId ?? '').trim().toUpperCase());
  if (suffixMatch) {
    if (suffixMatch[1] === 'L') return '1';
    if (suffixMatch[1] === 'M' || suffixMatch[1] === 'N') return '2';
    if (suffixMatch[1] === 'H') return '3';
  }

  return undefined;
}

export function extractQcLotCandidate(msg: NormalizedLabMessage): string | undefined {
  const fromMeta = (msg.deviceMetadata.qcLot || msg.deviceMetadata.lotNo || '').trim();
  if (fromMeta) return fromMeta;
  const sid = (msg.sampleId ?? '').trim();
  if (!sid || sid === 'UNKNOWN') return undefined;
  const stripped = sid.replace(/^QC[-_\s]*/i, '').trim();
  return stripped || sid;
}

function normalizeAlatName(s?: string): string {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Matches an analyzer QC item to an active `QcMaterial` in `lis.labkespurwakarta.com`.
 * Requires exact `test_kode` match and (when known) exact `level` match; prefers exact lot + analyzer match.
 */
export function matchQcMaterial(
  materials: GeneralLisQcMaterial[],
  item: NormalizedResultItem,
  msg: NormalizedLabMessage,
  qcLevel?: '1' | '2' | '3',
  qcLot?: string
): GeneralLisQcMaterial | null {
  const itemCodes = new Set<string>(
    [item.lisCode, item.rawCode, ...(item.lisCodeAliases ?? [])]
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean)
  );

  const active = materials.filter(
    (m) =>
      !m.is_deleted &&
      m.status_lot !== 'selesai' &&
      itemCodes.has((m.test_kode ?? '').trim().toUpperCase())
  );
  if (active.length === 0) return null;

  const levelFiltered = qcLevel
    ? active.filter((m) => String(m.level ?? '').trim() === qcLevel)
    : active;
  if (levelFiltered.length === 0) return null;

  const lotNorm = (qcLot ?? '').trim().toUpperCase();
  const sidUpper = (msg.sampleId ?? '').trim().toUpperCase();
  const instNorm = normalizeAlatName(msg.instrumentName);
  const instIdNorm = normalizeAlatName(msg.instrumentId);

  const scored = levelFiltered.map((m) => {
    let score = 0;
    const mLot = (m.lot ?? '').trim().toUpperCase();
    if (mLot && (mLot === lotNorm || (lotNorm && lotNorm.includes(mLot)) || (sidUpper && sidUpper.includes(mLot)))) {
      score += 100;
    }
    const mAlat = normalizeAlatName(m.alat);
    if (mAlat) {
      const sameSeries =
        (instNorm.includes('mindraybs') && /bs\d{2,4}|mindraybs/.test(mAlat)) ||
        (instNorm.includes('mindraybc') && /bc\d{2,4}|mindraybc/.test(mAlat)) ||
        (instNorm.includes('sysmex') && /xn\d{2,4}|sysmex/.test(mAlat));
      if (instNorm.includes(mAlat) || mAlat.includes(instNorm) || instIdNorm.includes(mAlat) || sameSeries) {
        score += 30;
      } else {
        // Explicit mismatch with a different analyzer model (e.g. Sysmex vs Mindray)
        score -= 50;
      }
    }
    if (m.status_lot === 'aktif') score += 5;
    return { material: m, score };
  });

  scored.sort((a, b) => b.score - a.score);
  if (scored[0].score < 0) return null;

  // If multiple materials tie at the top without a clear lot/analyzer winner, avoid guessing the wrong lot/level
  if (scored.length > 1 && scored[0].score === scored[1].score) {
    return null;
  }

  return scored[0].material;
}

/**
 * Evaluates Z-score and Westgard rules (1-2s, 1-3s, 2-2s, R-4s) identically to `lis-lab-klinik/src/lib/qc.server.js`.
 */
export function evaluateWestgard(
  nilai: number,
  material: GeneralLisQcMaterial,
  previousRunSameLot?: GeneralLisQcRun | null,
  sameDayOtherLevelRuns: GeneralLisQcRun[] = []
): {
  zscore: number;
  aturan_dilanggar: string[];
  status: 'diterima' | 'peringatan' | 'ditolak';
  dasar: 'lab' | 'target';
} {
  const pakaiLab =
    material.status_lot === 'aktif' &&
    Number(material.mean_lab) > 0 &&
    Number(material.sd_lab) > 0;
  const mean = Number(pakaiLab ? material.mean_lab : material.mean_target);
  const sd = Number(pakaiLab ? material.sd_lab : material.sd_target);
  if (!Number.isFinite(mean) || !Number.isFinite(sd) || sd <= 0) {
    throw new Error(`Mean/SD bahan QC ${material.nama_bahan} level ${material.level} tidak valid`);
  }

  const z = (nilai - mean) / sd;
  const aturan: string[] = Math.abs(z) > 3 ? ['1-3s'] : Math.abs(z) > 2 ? ['1-2s'] : [];

  // Cross-level 2-2s & R-4s on the same day (same test + analyzer, other level)
  for (const other of sameDayOtherLevelRuns) {
    if (other.qc_material_id === material.id) continue;
    const zOther = Number(other.zscore);
    if (!Number.isFinite(zOther)) continue;
    if (Math.abs(z) > 2 && Math.abs(zOther) > 2 && Math.sign(z) === Math.sign(zOther)) {
      if (!aturan.includes('2-2s')) aturan.push('2-2s');
    }
    if (Math.sign(z) !== Math.sign(zOther) && Math.abs(z - zOther) > 4) {
      if (!aturan.includes('R-4s')) aturan.push('R-4s');
    }
  }

  // Cross-day 2-2s against latest prior run of the same QcMaterial
  const zPrev = Number(previousRunSameLot?.zscore);
  if (
    previousRunSameLot &&
    Number.isFinite(zPrev) &&
    Math.abs(z) > 2 &&
    Math.abs(zPrev) > 2 &&
    Math.sign(z) === Math.sign(zPrev) &&
    !aturan.includes('2-2s')
  ) {
    aturan.push('2-2s');
  }

  const status: 'diterima' | 'peringatan' | 'ditolak' = aturan.some((a) => ATURAN_DITOLAK.has(a))
    ? 'ditolak'
    : aturan.length > 0
    ? 'peringatan'
    : 'diterima';

  return {
    zscore: roundTo(z, 3),
    aturan_dilanggar: aturan,
    status,
    dasar: pakaiLab ? 'lab' : 'target',
  };
}

function buildEntityUrl(baseUrl: string, entity: string, id?: string, query?: Record<string, unknown>, extra?: Record<string, string>): string {
  const base = baseUrl.replace(/\/$/, '');
  let url = id ? `${base}/${entity}/${encodeURIComponent(id)}` : `${base}/${entity}`;
  const params = new URLSearchParams();
  if (query && Object.keys(query).length > 0) {
    params.set('q', JSON.stringify(query));
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      params.set(k, v);
    }
  }
  const qs = params.toString();
  if (qs) url += `?${qs}`;
  return url;
}

export async function deliverQcToGeneralLis(
  msg: NormalizedLabMessage,
  target: GeneralLisTargetConfig,
  fetchJson: QcFetchFn
): Promise<{ writtenCount: number; skippedBackground: boolean }> {
  const classification = classifySampleForHematology(msg.sampleId, msg.patientName, msg.isQc);
  if (classification.skip && classification.kind === 'background') {
    return { writtenCount: 0, skippedBackground: true };
  }

  if (!target.apiBaseUrl) {
    throw new Error('generalLis.apiBaseUrl belum dikonfigurasi untuk pengiriman QC');
  }

  const qcLevel = normalizeQcLevel(msg.deviceMetadata.qcLevel, msg.sampleId, msg.patientName);
  const qcLot = extractQcLotCandidate(msg);
  const operatorEmail = target.bridgeOperatorEmail ?? 'bridge@labkespurwakarta.com';

  const matRes = await fetchJson(
    buildEntityUrl(target.apiBaseUrl, 'QcMaterial', undefined, { is_deleted: { $ne: true } }, { limit: '500' }),
    { method: 'GET' }
  );
  const materials = extractList<GeneralLisQcMaterial>(matRes.json);

  const now = new Date();
  const waktu = now.toISOString();
  const tanggal = todayJakartaYmd(now);

  // Fetch today's existing QC runs once so 3-level morning runs automatically evaluate cross-level R-4s and 2-2s!
  const todayRunsRes = await fetchJson(
    buildEntityUrl(target.apiBaseUrl, 'QcRun', undefined, { tanggal, is_deleted: { $ne: true } }, { limit: '300' }),
    { method: 'GET' }
  );
  const todayRuns = extractList<GeneralLisQcRun>(todayRunsRes.json);

  let writtenCount = 0;
  for (const item of msg.items) {
    if (item.valueType === 'graphic' || item.valueType === 'flag') continue;
    const parsedVal = parseAnalyzerValue(item.value);
    if (parsedVal.invalidMarker || parsedVal.numeric === null) continue;

    const material = matchQcMaterial(materials, item, msg, qcLevel, qcLot);
    if (!material) continue;

    // Fetch latest previous run for this QcMaterial to evaluate cross-day 2-2s
    const prevRes = await fetchJson(
      buildEntityUrl(
        target.apiBaseUrl,
        'QcRun',
        undefined,
        { qc_material_id: material.id, is_deleted: { $ne: true } },
        { sort: '-waktu', limit: '1' }
      ),
      { method: 'GET' }
    );
    const prevRun = extractList<GeneralLisQcRun>(prevRes.json)[0] ?? null;

    const sameDayOthers = todayRuns.filter(
      (r) =>
        r.qc_material_id !== material.id &&
        (r.test_kode ?? '').trim().toUpperCase() === material.test_kode.trim().toUpperCase() &&
        normalizeAlatName(r.alat) === normalizeAlatName(material.alat || msg.instrumentName)
    );

    const evalRes = evaluateWestgard(parsedVal.numeric, material, prevRun, sameDayOthers);
    const noteParts = [`Auto-QC dari ${msg.instrumentName}`];
    if (qcLot) noteParts.push(`Lot: ${qcLot}`);
    if (msg.sampleId) noteParts.push(`ID: ${msg.sampleId}`);

    const qcRunPayload: GeneralLisQcRun = {
      qc_material_id: material.id,
      test_kode: material.test_kode,
      alat: material.alat || msg.instrumentName,
      level: String(material.level),
      nilai: parsedVal.numeric,
      waktu,
      tanggal,
      petugas_email: operatorEmail,
      zscore: evalRes.zscore,
      aturan_dilanggar: evalRes.aturan_dilanggar,
      status: evalRes.status,
      catatan: noteParts.join(' | '),
    };

    const createdRes = await fetchJson(
      buildEntityUrl(target.apiBaseUrl, 'QcRun'),
      { method: 'POST', body: qcRunPayload }
    );
    const createdObj = (createdRes.json ?? {}) as { id?: string };
    todayRuns.push({ ...qcRunPayload, id: createdObj.id });
    writtenCount += 1;

    // Baseline lot auto-updates mean_lab & sd_lab once >= 20 runs are collected (matches qc.server.js)
    if (material.status_lot === 'baseline') {
      const allRunsRes = await fetchJson(
        buildEntityUrl(
          target.apiBaseUrl,
          'QcRun',
          undefined,
          { qc_material_id: material.id, is_deleted: { $ne: true } },
          { limit: '500' }
        ),
        { method: 'GET' }
      );
      const allRuns = extractList<GeneralLisQcRun>(allRunsRes.json);
      if (allRuns.length >= 20) {
        const st = computeMeanSd(allRuns.map((r) => Number(r.nilai)));
        if (st.mean !== null && st.sd !== null && st.sd > 0) {
          const nextMean = roundTo(st.mean, 4);
          const nextSd = roundTo(st.sd, 4);
          if (nextMean !== material.mean_lab || nextSd !== material.sd_lab) {
            await fetchJson(
              buildEntityUrl(target.apiBaseUrl, 'QcMaterial', material.id),
              { method: 'PUT', body: { mean_lab: nextMean, sd_lab: nextSd } }
            );
            material.mean_lab = nextMean;
            material.sd_lab = nextSd;
          }
        }
      }
    }
  }

  if (writtenCount === 0) {
    throw new Error(
      `QC '${msg.sampleId}' (Alat: ${msg.instrumentName}, Level: ${qcLevel ?? '?'}, Lot: ${qcLot ?? '-'}) belum cocok dengan Bahan QC aktif di ${target.apiBaseUrl.replace(/\/api\/entities$/, '')}/bahan-qc`
    );
  }

  return { writtenCount, skippedBackground: false };
}
