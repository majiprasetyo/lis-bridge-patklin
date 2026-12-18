import type { DriverType, NormalizedLabMessage, NormalizedResultItem } from '../types.ts';

export const HEMATOLOGY_DRIVERS = new Set<DriverType>(['sysmex-xn330', 'mindray-bc20s-30s']);

/**
 * Exact 5 hematology parameters in LIS "Input Hasil Pemeriksaan" order.
 * Differential count (Basofil, Eosinofil, Neutrofil, Limfosit, Monosit / Lymph, Mid, Gran)
 * is intentionally excluded because it is entered manually.
 */
export const HEMATOLOGY_CORE_PARAMS = [
  {
    key: 'hgb',
    mcuKode: 'HEM-001',
    header: 'Hemoglobin (g/dL)',
    shortLabel: 'HGB',
    codes: new Set(['HGB', 'HB', 'HEM-001']),
    multiplyBy1000IfSmall: false,
    roundToInt: false,
    normalMin: 12,
    normalMax: 16,
    numFmt: '0.0',
  },
  {
    key: 'wbc',
    mcuKode: 'HEM-002',
    header: 'Hitung Jumlah Leukosit (/µL)',
    shortLabel: 'WBC',
    codes: new Set(['WBC', 'LEU', 'HEM-002']),
    multiplyBy1000IfSmall: true,
    roundToInt: true,
    normalMin: 4000,
    normalMax: 10000,
    numFmt: '#,##0',
  },
  {
    key: 'plt',
    mcuKode: 'HEM-005',
    header: 'Hitung Jumlah Trombosit (/µL)',
    shortLabel: 'PLT',
    codes: new Set(['PLT', 'TROM', 'HEM-005']),
    multiplyBy1000IfSmall: true,
    roundToInt: true,
    normalMin: 150000,
    normalMax: 400000,
    numFmt: '#,##0',
  },
  {
    key: 'rbc',
    mcuKode: 'HEM-003',
    header: 'Hitung Jumlah Eritrosit (juta/µL)',
    shortLabel: 'RBC',
    codes: new Set(['RBC', 'ERI', 'HEM-003']),
    multiplyBy1000IfSmall: false,
    roundToInt: false,
    normalMin: 4.0,
    normalMax: 5.5,
    numFmt: '0.00',
  },
  {
    key: 'hct',
    mcuKode: 'HEM-004',
    header: 'Hematokrit (%)',
    shortLabel: 'HCT',
    codes: new Set(['HCT', 'HT', 'HEM-004']),
    multiplyBy1000IfSmall: false,
    roundToInt: false,
    normalMin: 35,
    normalMax: 48,
    numFmt: '0.0',
  },
] as const;

export type HematologyParamKey = (typeof HEMATOLOGY_CORE_PARAMS)[number]['key'];
export const HEMATOLOGY_CORE_MCU_KODES = new Set<string>(HEMATOLOGY_CORE_PARAMS.map((p) => p.mcuKode));

/**
 * 6 Differential Count parameters for 5-part hematology analyzers (Sysmex XN-330).
 * Rounded to integer so total is always strictly 100%:
 * - sum < 100 -> Neutrofil Batang = 100 - sum
 * - sum === 100 -> Neutrofil Batang = 0
 * - sum > 100 -> excess deducted from Neutrofil Segmen (Neutrofil Batang = 0)
 */
export const HEMATOLOGY_DIFF_PARAMS = [
  { key: 'basofil', mcuKode: 'HEM-006', header: 'Basofil (%)', shortLabel: 'BASO%', codes: new Set(['BASO%', 'BAS%', 'DIFF-BAS', 'HEM-006']), normalMin: 0, normalMax: 0 },
  { key: 'eosinofil', mcuKode: 'HEM-007', header: 'Eosinofil (%)', shortLabel: 'EO%', codes: new Set(['EO%', 'EOS%', 'DIFF-EOS', 'HEM-007']), normalMin: 1, normalMax: 6 },
  { key: 'neutrofilBatang', mcuKode: 'HEM-008', header: 'Neutrofil Batang (%)', shortLabel: 'STAB%', codes: new Set(['HEM-008']), normalMin: 3, normalMax: 6 },
  { key: 'neutrofilSegmen', mcuKode: 'HEM-009', header: 'Neutrofil Segmen (%)', shortLabel: 'NEUT%', codes: new Set(['NEUT%', 'NEU%', 'DIFF-NEU', 'HEM-009']), normalMin: 40, normalMax: 70 },
  { key: 'limfosit', mcuKode: 'HEM-010', header: 'Limfosit (%)', shortLabel: 'LYMPH%', codes: new Set(['LYMPH%', 'LYM%', 'DIFF-LIM', 'HEM-010']), normalMin: 20, normalMax: 45 },
  { key: 'monosit', mcuKode: 'HEM-011', header: 'Monosit (%)', shortLabel: 'MONO%', codes: new Set(['MONO%', 'MON%', 'DIFF-MON', 'HEM-011']), normalMin: 2, normalMax: 10 },
] as const;

export type HematologyDiffKey = (typeof HEMATOLOGY_DIFF_PARAMS)[number]['key'];
export const HEMATOLOGY_DIFF_MCU_KODES = new Set<string>(HEMATOLOGY_DIFF_PARAMS.map((p) => p.mcuKode));

export interface DiffCount100Result {
  basofil: number;
  eosinofil: number;
  neutrofilBatang: number;
  neutrofilSegmen: number;
  limfosit: number;
  monosit: number;
  total: number;
}

/**
 * Rounds the 5 raw percentages from a 5-part analyzer (Sysmex XN-330) into 6 integer values
 * whose sum is guaranteed to be exactly 100:
 * - If rounded sum < 100: Neutrofil Batang = 100 - sum
 * - If rounded sum === 100: Neutrofil Batang = 0
 * - If rounded sum > 100: excess (sum - 100) is subtracted from Neutrofil Segmen (and Neutrofil Batang = 0)
 */
export function computeDiffCount100(raw: {
  basofil: number;
  eosinofil: number;
  neutrofilSegmen: number;
  limfosit: number;
  monosit: number;
}): DiffCount100Result {
  let basofil = Math.max(0, Math.round(raw.basofil));
  let eosinofil = Math.max(0, Math.round(raw.eosinofil));
  let neutrofilSegmen = Math.max(0, Math.round(raw.neutrofilSegmen));
  let limfosit = Math.max(0, Math.round(raw.limfosit));
  let monosit = Math.max(0, Math.round(raw.monosit));
  let neutrofilBatang = 0;

  const sum5 = basofil + eosinofil + neutrofilSegmen + limfosit + monosit;
  if (sum5 < 100) {
    neutrofilBatang = 100 - sum5;
  } else if (sum5 > 100) {
    let excess = sum5 - 100;
    const takeFromSeg = Math.min(neutrofilSegmen, excess);
    neutrofilSegmen -= takeFromSeg;
    excess -= takeFromSeg;
    // Safety fallback if Neutrofil Segmen was smaller than excess (rare extreme case)
    if (excess > 0) {
      const takeFromLim = Math.min(limfosit, excess);
      limfosit -= takeFromLim;
      excess -= takeFromLim;
    }
    if (excess > 0) {
      const takeFromMon = Math.min(monosit, excess);
      monosit -= takeFromMon;
      excess -= takeFromMon;
    }
    if (excess > 0) {
      const takeFromEo = Math.min(eosinofil, excess);
      eosinofil -= takeFromEo;
      excess -= takeFromEo;
    }
    if (excess > 0) {
      basofil = Math.max(0, basofil - excess);
    }
    neutrofilBatang = 0;
  }

  return {
    basofil,
    eosinofil,
    neutrofilBatang,
    neutrofilSegmen,
    limfosit,
    monosit,
    total: basofil + eosinofil + neutrofilBatang + neutrofilSegmen + limfosit + monosit,
  };
}

export interface ParsedAnalyzerValue {
  numeric: number | null;
  displayText: string | null;
  invalidMarker: string | null;
  extractedFlag?: string;
}

export function isInvalidAnalyzerValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes('*****')) return '*****';
  if (trimmed.includes('+++++')) return '+++++';
  if (/^\*{3,}$/.test(trimmed)) return trimmed;
  if (/^\+{3,}$/.test(trimmed)) return trimmed;
  return null;
}

/**
 * Cleans analyzer value strings that may carry flag prefixes like "RH 16.6 ", "RL 36.6 ",
 * "R 4.34 ", "L 10.5 ", "H 18.2 " or invalid markers like " ***** " / "+++++".
 */
export function parseAnalyzerValue(raw: string): ParsedAnalyzerValue {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    return { numeric: null, displayText: null, invalidMarker: null };
  }
  const invalidMarker = isInvalidAnalyzerValue(trimmed);
  if (invalidMarker) {
    return { numeric: null, displayText: null, invalidMarker };
  }

  let extractedFlag: string | undefined;
  let cleaned = trimmed;
  const prefixMatch = /^(RH|RL|R|H|L)\s+(.+)$/i.exec(cleaned);
  if (prefixMatch) {
    extractedFlag = prefixMatch[1].toUpperCase();
    cleaned = prefixMatch[2].trim();
  }

  const invalidAfterPrefix = isInvalidAnalyzerValue(cleaned);
  if (invalidAfterPrefix) {
    return { numeric: null, displayText: null, invalidMarker: invalidAfterPrefix, extractedFlag };
  }

  const numStr = cleaned.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(numStr)) {
    return { numeric: null, displayText: null, invalidMarker: null, extractedFlag };
  }
  const num = Number(numStr);
  if (!Number.isFinite(num)) {
    return { numeric: null, displayText: null, invalidMarker: null, extractedFlag };
  }

  return {
    numeric: num,
    displayText: numStr,
    invalidMarker: null,
    extractedFlag,
  };
}

export type SampleSkipDecision =
  | { skip: false; suspiciousQc: boolean; reason?: string }
  | { skip: true; kind: 'background' | 'qc'; reason: string };

/**
 * Classifies a sample based on Sample ID, Patient Name, and analyzer QC flag:
 * - Background -> skip (grouped per date in "Dilewati" sheet)
 * - QC-, QC (standalone/digits), Control, Kontrol, CAL -> skip (listed individually in "Dilewati")
 * - Ambiguous QC-like names (e.g. "qch") -> DO NOT skip; process with note "dicurigai QC, cek manual"
 */
export function classifySampleForHematology(
  sampleId?: string,
  patientName?: string,
  analyzerIsQc = false
): SampleSkipDecision {
  const sid = (sampleId ?? '').trim();
  const pname = (patientName ?? '').trim();
  const combined = `${sid} ${pname}`.trim();

  if (/^background\b/i.test(sid) || /^background\b/i.test(pname)) {
    return { skip: true, kind: 'background', reason: 'Background' };
  }

  // Explicit QC / Control / Kontrol / CAL patterns
  const explicitQcPatterns: Array<{ re: RegExp; label: string }> = [
    { re: /\bQC-/i, label: 'QC-' },
    { re: /(?:^|[\s_-])QC(?:\d+(?:[A-Z0-9_-]*)?)?(?:$|[\s_-])/i, label: 'QC' },
    { re: /\bcontrol\b/i, label: 'Control' },
    { re: /\bkontrol\b/i, label: 'Kontrol' },
    { re: /(?:^|[\s_-])CAL(?:[-_\d][A-Z0-9_-]*)?(?:$|[\s_-])/i, label: 'CAL' },
    { re: /control|kontrol/i, label: 'Control/Kontrol' },
  ];

  for (const { re, label } of explicitQcPatterns) {
    if (re.test(sid) || re.test(pname)) {
      return { skip: true, kind: 'qc', reason: `Dilewati (${label})` };
    }
  }

  if (analyzerIsQc) {
    return { skip: true, kind: 'qc', reason: 'Flag QC dari alat' };
  }

  // Suspicious but unclear control-like names (e.g., "qch", "qcl", "qcm", "ctrl") -> DO NOT skip!
  if (/\bqc[a-z]+/i.test(combined) || /\bctrl\b/i.test(combined)) {
    return { skip: false, suspiciousQc: true, reason: 'dicurigai QC, cek manual' };
  }

  return { skip: false, suspiciousQc: false };
}

/**
 * Splits Sample ID and First Name / Patient Name into clean "No. Sampel" and "Nama":
 * - If both exist -> keep both (trimmed).
 * - If First Name is empty and Sample ID is "ASEP MULYANA 037" -> No. Sampel "037", Nama "ASEP MULYANA".
 * - If First Name is empty and Sample ID is pure text (person name) -> move to Nama, No. Sampel empty.
 * - If First Name is empty and Sample ID is numeric -> No. Sampel = Sample ID, Nama empty.
 */
export function resolveSampleIdentity(
  rawSampleId?: string,
  rawPatientName?: string
): { noSampel: string; nama: string } {
  const sid = (rawSampleId ?? '').replace(/\s+/g, ' ').trim();
  const pname = (rawPatientName ?? '').replace(/\s+/g, ' ').trim();

  if (pname && sid.toLowerCase() !== pname.toLowerCase()) {
    return { noSampel: sid, nama: pname };
  }
  if (!sid || sid === 'UNKNOWN') {
    return { noSampel: '', nama: '' };
  }

  // Pure numeric sample ID (daily sequence like "1", "015")
  if (/^\d+$/.test(sid)) {
    return { noSampel: sid, nama: '' };
  }

  // Structured code like MCU-1448-0912-037 or LAB-HEM-001 -> keep as No. Sampel
  if (/^[A-Z0-9]+-[A-Z0-9-]+$/i.test(sid)) {
    return { noSampel: sid, nama: '' };
  }

  // "ASEP MULYANA 037", "DEDEH S 22A", "MASLIHATI 24 A", "NATI 017AB" (person name + trailing daily number/suffix)
  const namePlusNum = /^([A-Za-z][A-Za-z.,'\s-]{1,}?)\s+(\d{1,4}(?:\s*[A-Za-z]{1,2})?)$/.exec(sid);
  if (namePlusNum) {
    return {
      noSampel: namePlusNum[2].replace(/\s+/g, '').trim(),
      nama: namePlusNum[1].replace(/\s+/g, ' ').trim(),
    };
  }

  // Pure text without digits (a person's name typed into Sample ID)
  if (/[A-Za-z]/.test(sid) && !/\d/.test(sid)) {
    return { noSampel: '', nama: sid };
  }

  return { noSampel: sid, nama: '' };
}

export interface ExtractedHematologyRow {
  driver: DriverType;
  timestamp: Date;
  dateStr: string; // YYYY-MM-DD (local)
  timeStr: string; // HH:MM (local)
  noSampel: string;
  nama: string;
  values: Record<HematologyParamKey, number | null>;
  outOfRange: Record<HematologyParamKey, boolean>;
  diffValues: Record<HematologyDiffKey, number | null>;
  diffOutOfRange: Record<HematologyDiffKey, boolean>;
  notes: string[];
  invalidParams: string[];
  suspiciousQc: boolean;
  anomalies: string[];
}

function parseCompletedTimestamp(msg: NormalizedLabMessage): Date {
  const completedAt = msg.items.find((i) => i.completedAt)?.completedAt?.trim();
  if (completedAt) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?/.exec(completedAt);
    if (m) {
      return new Date(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6] ?? '0')
      );
    }
  }
  const d = new Date(msg.receivedAt);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

export function formatLocalDateYmd(d: Date): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatLocalTimeHm(d: Date): string {
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function findItemForParam(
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

export function extractHematologyRowFromMessage(msg: NormalizedLabMessage): {
  skipDecision: SampleSkipDecision;
  row: ExtractedHematologyRow;
} {
  const skipDecision = classifySampleForHematology(msg.sampleId, msg.patientName, msg.isQc);
  const { noSampel, nama } = resolveSampleIdentity(msg.sampleId, msg.patientName);
  const ts = parseCompletedTimestamp(msg);

  const values: Record<HematologyParamKey, number | null> = {
    hgb: null,
    wbc: null,
    plt: null,
    rbc: null,
    hct: null,
  };
  const outOfRange: Record<HematologyParamKey, boolean> = {
    hgb: false,
    wbc: false,
    plt: false,
    rbc: false,
    hct: false,
  };
  const diffValues: Record<HematologyDiffKey, number | null> = {
    basofil: null,
    eosinofil: null,
    neutrofilBatang: null,
    neutrofilSegmen: null,
    limfosit: null,
    monosit: null,
  };
  const diffOutOfRange: Record<HematologyDiffKey, boolean> = {
    basofil: false,
    eosinofil: false,
    neutrofilBatang: false,
    neutrofilSegmen: false,
    limfosit: false,
    monosit: false,
  };
  const notes: string[] = [];
  const invalidParams: string[] = [];
  const anomalies: string[] = [];

  if (!skipDecision.skip && skipDecision.suspiciousQc) {
    notes.push('dicurigai QC, cek manual');
  }

  for (const param of HEMATOLOGY_CORE_PARAMS) {
    const item = findItemForParam(msg.items, param.codes);
    if (!item) continue;

    const parsed = parseAnalyzerValue(item.value);
    if (parsed.invalidMarker) {
      const note = `${param.shortLabel} tidak valid dari alat (${parsed.invalidMarker}), cek manual`;
      notes.push(note);
      invalidParams.push(note);
      continue;
    }
    if (parsed.numeric === null) continue;

    let finalVal = parsed.numeric;
    // Ensure 10^9/L or 10*3/uL WBC/PLT is converted to /µL integer without floating-point drift
    const unitLower = (item.unit ?? '').toLowerCase();
    if (param.multiplyBy1000IfSmall) {
      const unitLooksScaled = unitLower.includes('10*3') || unitLower.includes('10^3') || unitLower.includes('10*9') || unitLower.includes('10^9');
      if (unitLooksScaled) {
        finalVal = Math.round(finalVal * 1000);
      } else if (param.roundToInt) {
        finalVal = Math.round(finalVal);
      }
    }

    values[param.key] = finalVal;
    if (finalVal < param.normalMin || finalVal > param.normalMax) {
      outOfRange[param.key] = true;
    }
  }

  // 5-part differential count (Sysmex XN-330 & Mindray BC-5150): round & normalize total to 100% (remainder -> Neutrofil Batang)
  // 3-part hematology (Mindray BC-20s/30s with only LYM%/MID%/GRAN%): diff count excluded (manual entry)
  if (HEMATOLOGY_DRIVERS.has(msg.driver)) {
    const rawDiff: Partial<Record<'basofil' | 'eosinofil' | 'neutrofilSegmen' | 'limfosit' | 'monosit', number>> = {};
    let hasInvalidDiff = false;
    for (const dp of HEMATOLOGY_DIFF_PARAMS) {
      if (dp.key === 'neutrofilBatang') continue;
      const item = findItemForParam(msg.items, dp.codes);
      if (!item) continue;
      const parsed = parseAnalyzerValue(item.value);
      if (parsed.invalidMarker) {
        const note = `${dp.shortLabel} tidak valid dari alat (${parsed.invalidMarker}), cek manual`;
        notes.push(note);
        invalidParams.push(note);
        hasInvalidDiff = true;
        continue;
      }
      if (parsed.numeric !== null) {
        rawDiff[dp.key] = parsed.numeric;
      }
    }

    const hasComplete5Part =
      !hasInvalidDiff &&
      rawDiff.basofil !== undefined &&
      rawDiff.eosinofil !== undefined &&
      rawDiff.neutrofilSegmen !== undefined &&
      rawDiff.limfosit !== undefined &&
      rawDiff.monosit !== undefined;

    if (hasComplete5Part) {
      const norm = computeDiffCount100({
        basofil: rawDiff.basofil!,
        eosinofil: rawDiff.eosinofil!,
        neutrofilSegmen: rawDiff.neutrofilSegmen!,
        limfosit: rawDiff.limfosit!,
        monosit: rawDiff.monosit!,
      });
      for (const dp of HEMATOLOGY_DIFF_PARAMS) {
        const v = norm[dp.key];
        diffValues[dp.key] = v;
        if (v < dp.normalMin || v > dp.normalMax) {
          diffOutOfRange[dp.key] = true;
        }
      }
    } else if (msg.driver === 'mindray-bc20s-30s' && !hasInvalidDiff) {
      // 3-part Mindray BC-30 / BC-20s:
      // Map LYM% -> Limfosit (rounded integer) and GRAN% -> Neutrofil Segmen (rounded integer);
      // Basofil, Eosinofil, Neutrofil Batang, Monosit remain null for manual entry.
      const granItem = findItemForParam(msg.items, new Set(['GRAN%', 'GRA%', '10030']));
      let granNum: number | null = null;
      if (granItem) {
        const parsedGran = parseAnalyzerValue(granItem.value);
        if (parsedGran.invalidMarker) {
          const note = `GRAN% tidak valid dari alat (${parsedGran.invalidMarker}), cek manual`;
          notes.push(note);
          invalidParams.push(note);
        } else if (parsedGran.numeric !== null) {
          granNum = parsedGran.numeric;
        }
      }
      if (rawDiff.limfosit !== undefined) {
        const v = Math.max(0, Math.round(rawDiff.limfosit));
        diffValues.limfosit = v;
        if (v < 20 || v > 45) diffOutOfRange.limfosit = true;
      }
      if (granNum !== null) {
        const v = Math.max(0, Math.round(granNum));
        diffValues.neutrofilSegmen = v;
        if (v < 40 || v > 70) diffOutOfRange.neutrofilSegmen = true;
      }
      if (diffValues.limfosit !== null || diffValues.neutrofilSegmen !== null) {
        notes.push('Alat 3-part: Limfosit (LYM%) & Neutrofil Segmen (GRAN%) otomatis; Basofil/Eosinofil/Batang/Monosit diisi manual');
      } else {
        notes.push('Alat 3-part: hitung jenis diisi manual');
      }
    }
  }

  // Clinical plausibility checks
  if (values.hgb !== null && values.hgb <= 0) {
    const note = 'Hb bernilai 0 atau negatif, cek manual';
    notes.push(note);
    anomalies.push(note);
  }
  if (values.hgb !== null && values.hgb > 0 && values.hct !== null && values.hct > 0) {
    const ratio = values.hct / values.hgb;
    if (ratio < 2.2 || ratio > 3.8) {
      const note = `Hb (${values.hgb}) dan Hematokrit (${values.hct}%) tidak sebanding, cek manual`;
      notes.push(note);
      anomalies.push(note);
    }
  }

  return {
    skipDecision,
    row: {
      driver: msg.driver,
      timestamp: ts,
      dateStr: formatLocalDateYmd(ts),
      timeStr: formatLocalTimeHm(ts),
      noSampel,
      nama,
      values,
      outOfRange,
      diffValues,
      diffOutOfRange,
      notes,
      invalidParams,
      suspiciousQc: !skipDecision.skip && skipDecision.suspiciousQc,
      anomalies,
    },
  };
}
