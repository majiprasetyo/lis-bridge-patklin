import type { StoredLabResult } from '../db/store.ts';
import type { NormalizedLabMessage, NormalizedResultItem } from '../types.ts';
import {
  HEMATOLOGY_CORE_PARAMS,
  HEMATOLOGY_DRIVERS,
  extractHematologyRowFromMessage,
  parseAnalyzerValue,
} from './hematology-rules.ts';

export interface AutofillHematologyValues {
  hgb: string | null;
  wbcPerUl: string | null;
  wbc10e3: string | null;
  rbc: string | null;
  hct: string | null;
  pltPerUl: string | null;
  plt10e3: string | null;
  basofil: string | null;
  eosinofil: string | null;
  neutrofil: string | null;
  neutrofilBatang: string | null;
  neutrofilSegmen: string | null;
  limfosit: string | null;
  monosit: string | null;
  mcv: string | null;
  mch: string | null;
  mchc: string | null;
}

export interface AutofillOtherItem {
  lisCode: string;
  rawCode: string;
  name: string;
  value: string;
  unit?: string;
  abnormalFlag?: string;
}

export interface AutofillSampleEntry {
  resultId: number;
  instrumentId: string;
  driver: string;
  receivedAt: string;
  dateStr: string;
  timeStr: string;
  rawSampleId: string;
  noSampel: string;
  nama: string;
  isHematology: boolean;
  hasDiffCount: boolean;
  hematology: AutofillHematologyValues | null;
  otherItems: AutofillOtherItem[];
  notes: string[];
  outOfRangeKeys: string[];
  suspiciousQc: boolean;
}

const INDEX_PARAM_SPECS = [
  { key: 'mcv', label: 'MCV', codes: new Set(['MCV']) },
  { key: 'mch', label: 'MCH', codes: new Set(['MCH']) },
  { key: 'mchc', label: 'MCHC', codes: new Set(['MCHC']) },
] as const;

function findItemByCodes(
  items: NormalizedResultItem[],
  codes: ReadonlySet<string>
): NormalizedResultItem | undefined {
  return items.find((it) => {
    const raw = it.rawCode.trim().toUpperCase();
    const lis = it.lisCode.trim().toUpperCase();
    if (codes.has(raw) || codes.has(lis)) return true;
    return (it.lisCodeAliases ?? []).some((a) => codes.has(a.trim().toUpperCase()));
  });
}

function formatNumberPlain(n: number | null): string | null {
  if (n === null || !Number.isFinite(n)) return null;
  return String(n);
}

/**
 * Formats a /µL integer WBC or PLT count into eLabkesda's 10^3/µL 3-decimal string:
 * e.g. 7900 -> "7.900", 211000 -> "211.000", 7960 -> "7.960".
 */
export function formatPerUlTo10e3(perUl: number | null): string | null {
  if (perUl === null || !Number.isFinite(perUl)) return null;
  return (perUl / 1000).toFixed(3);
}

export function buildAutofillEntry(
  stored: StoredLabResult,
  options?: { includeQc?: boolean }
): AutofillSampleEntry | null {
  let msg: NormalizedLabMessage;
  try {
    msg = JSON.parse(stored.payload_json) as NormalizedLabMessage;
  } catch {
    return null;
  }

  const { skipDecision, row } = extractHematologyRowFromMessage(msg);
  if (skipDecision.skip && !options?.includeQc) {
    return null;
  }

  const isHematology = HEMATOLOGY_DRIVERS.has(msg.driver);
  const notes = [...row.notes];
  const outOfRangeKeys: string[] = [];
  let hematology: AutofillHematologyValues | null = null;
  let hasDiffCount = false;

  if (isHematology) {
    for (const p of HEMATOLOGY_CORE_PARAMS) {
      if (row.outOfRange[p.key]) outOfRangeKeys.push(p.key);
    }

    const indexVals: Record<'mcv' | 'mch' | 'mchc', string | null> = {
      mcv: null,
      mch: null,
      mchc: null,
    };
    for (const spec of INDEX_PARAM_SPECS) {
      const item = findItemByCodes(msg.items, spec.codes);
      if (!item) continue;
      const parsed = parseAnalyzerValue(item.value);
      if (parsed.invalidMarker) {
        notes.push(`${spec.label} tidak valid dari alat (${parsed.invalidMarker}), cek manual`);
        continue;
      }
      if (parsed.numeric !== null) {
        indexVals[spec.key] = parsed.displayText ?? String(parsed.numeric);
      }
    }

    const hasAnyDiff =
      row.diffValues.basofil !== null ||
      row.diffValues.eosinofil !== null ||
      row.diffValues.neutrofilBatang !== null ||
      row.diffValues.neutrofilSegmen !== null ||
      row.diffValues.limfosit !== null ||
      row.diffValues.monosit !== null;
    hasDiffCount = hasAnyDiff;

    const neutrofilTotal =
      row.diffValues.neutrofilSegmen !== null
        ? row.diffValues.neutrofilSegmen + (row.diffValues.neutrofilBatang ?? 0)
        : null;

    if (hasAnyDiff) {
      if (row.diffOutOfRange.basofil) outOfRangeKeys.push('basofil');
      if (row.diffOutOfRange.eosinofil) outOfRangeKeys.push('eosinofil');
      if (row.diffOutOfRange.neutrofilBatang) outOfRangeKeys.push('neutrofilBatang');
      if (row.diffOutOfRange.neutrofilSegmen) outOfRangeKeys.push('neutrofilSegmen');
      if (neutrofilTotal !== null && (neutrofilTotal < 40 || neutrofilTotal > 70)) {
        outOfRangeKeys.push('neutrofil');
      }
      if (row.diffOutOfRange.limfosit) outOfRangeKeys.push('limfosit');
      if (row.diffOutOfRange.monosit) outOfRangeKeys.push('monosit');
    }

    hematology = {
      hgb: formatNumberPlain(row.values.hgb),
      wbcPerUl: formatNumberPlain(row.values.wbc),
      wbc10e3: formatPerUlTo10e3(row.values.wbc),
      rbc: formatNumberPlain(row.values.rbc),
      hct: formatNumberPlain(row.values.hct),
      pltPerUl: formatNumberPlain(row.values.plt),
      plt10e3: formatPerUlTo10e3(row.values.plt),
      basofil: formatNumberPlain(row.diffValues.basofil),
      eosinofil: formatNumberPlain(row.diffValues.eosinofil),
      neutrofil: formatNumberPlain(neutrofilTotal),
      neutrofilBatang: formatNumberPlain(row.diffValues.neutrofilBatang),
      neutrofilSegmen: formatNumberPlain(row.diffValues.neutrofilSegmen),
      limfosit: formatNumberPlain(row.diffValues.limfosit),
      monosit: formatNumberPlain(row.diffValues.monosit),
      mcv: indexVals.mcv,
      mch: indexVals.mch,
      mchc: indexVals.mchc,
    };
  }

  const otherItems: AutofillOtherItem[] = [];
  if (!isHematology) {
    for (const item of msg.items) {
      const rawText = String(item.value ?? '').trim();
      if (!rawText) continue;
      const parsed = parseAnalyzerValue(rawText);
      if (parsed.invalidMarker) {
        notes.push(`${item.name || item.lisCode} tidak valid dari alat (${parsed.invalidMarker}), cek manual`);
        continue;
      }
      otherItems.push({
        lisCode: item.lisCode,
        rawCode: item.rawCode,
        name: item.name || item.lisCode,
        value: parsed.displayText ?? rawText,
        unit: item.unit,
        abnormalFlag: item.abnormalFlag,
      });
    }
  }

  return {
    resultId: stored.id,
    instrumentId: stored.instrument_id,
    driver: stored.driver,
    receivedAt: stored.created_at,
    dateStr: row.dateStr,
    timeStr: row.timeStr,
    rawSampleId: stored.sample_id,
    noSampel: row.noSampel,
    nama: row.nama,
    isHematology,
    hasDiffCount,
    hematology,
    otherItems,
    notes,
    outOfRangeKeys,
    suspiciousQc: row.suspiciousQc,
  };
}

export function buildAutofillList(
  storedResults: StoredLabResult[],
  options?: { q?: string; limit?: number; includeQc?: boolean }
): AutofillSampleEntry[] {
  const query = (options?.q ?? '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(200, options?.limit ?? 40));
  const out: AutofillSampleEntry[] = [];

  for (const stored of storedResults) {
    const entry = buildAutofillEntry(stored, { includeQc: options?.includeQc });
    if (!entry) continue;

    if (query) {
      const hay = `${entry.rawSampleId} ${entry.noSampel} ${entry.nama} ${entry.instrumentId} ${entry.dateStr}`.toLowerCase();
      if (!hay.includes(query)) continue;
    }

    out.push(entry);
    if (out.length >= limit) break;
  }

  return out;
}
