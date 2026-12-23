import type { LisConfig, NormalizedLabMessage, NormalizedResultItem } from '../types.ts';
import {
  HEMATOLOGY_CORE_MCU_KODES,
  HEMATOLOGY_DIFF_PARAMS,
  HEMATOLOGY_DRIVERS,
  classifySampleForHematology,
  extractHematologyRowFromMessage,
  parseAnalyzerValue,
} from './hematology-rules.ts';

export type McuHajiFlag = 'Normal' | 'Abnormal' | 'H' | 'L' | 'Critical';

export interface McuHajiSample {
  id: string;
  sample_code: string;
  sample_type?: string;
  pendaftaran_id?: string;
  registration_id?: string;
  registration_number?: string;
  patient_id?: string;
  patient_name?: string;
  jenis_kelamin?: 'L' | 'P';
  puskesmas?: string;
}

export interface McuHajiOrderLookupResult {
  sampleId: string;
  patientId?: string;
  patientFirstName?: string;
  patientLastName?: string;
  patientDob?: string; // YYYYMMDD
  patientGender?: 'M' | 'F' | 'U';
  sampleType?: string; // S, U, P, C
  priority?: 'R' | 'S';
  lisTestCodes: string[];
}

export interface McuHajiPendaftaran {
  id: string;
  id_pendaftaran?: string;
  jemaah_id: string;
  nomor_registrasi: string;
  tanggal_registrasi?: string;
  puskesmas_pengirim?: string;
  status?: string;
}

export interface McuHajiJemaah {
  id: string;
  id_jemaah?: string;
  nomor_porsi?: string;
  nama_jemaah: string;
  jenis_kelamin?: 'L' | 'P';
  tanggal_lahir?: string;
  puskesmas?: string;
}

export interface McuHajiMasterTest {
  id: string;
  kode?: string;
  name: string;
  category?: string;
  normal_range?: string;
  unit?: string;
  method?: string;
  is_active?: boolean;
}

export interface McuHajiPemeriksaanItem {
  id: string;
  pendaftaran_id: string;
  nomor_registrasi?: string;
  test_id?: string;
  kode?: string;
  nama: string;
  kelompok?: string;
  satuan?: string;
  nilai_normal?: string;
  status?: string;
}

export interface McuHajiTestResult {
  id: string;
  registration_id: string;
  test_id?: string;
  test_name: string;
  status?: string;
  is_locked?: boolean;
}

export interface McuHajiFetchFn {
  (url: string, init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH'; body?: unknown }): Promise<{
    status: number;
    json: unknown;
  }>;
}

/**
 * Maps standard LIS / analyzer codes (from test-mappings.json or raw analyzer codes)
 * to MCU Haji Labkes PWK `MasterTest.kode` (or exact `MasterTest.name` when kode is blank).
 */
const CODE_TO_MCUHAJI_KODES: Record<string, string[]> = {
  // Hematologi (Sysmex XN-330 & Mindray BC-20s/30s)
  HB: ['HEM-001'],
  HGB: ['HEM-001'],
  LEU: ['HEM-002'],
  WBC: ['HEM-002'],
  ERI: ['HEM-003'],
  RBC: ['HEM-003'],
  HT: ['HEM-004'],
  HCT: ['HEM-004'],
  TROM: ['HEM-005'],
  PLT: ['HEM-005'],
  'DIFF-BAS': ['HEM-006'],
  'BASO%': ['HEM-006'],
  'BAS%': ['HEM-006'],
  'DIFF-EOS': ['HEM-007'],
  'EO%': ['HEM-007'],
  'EOS%': ['HEM-007'],
  'DIFF-NEU': ['HEM-009'],
  'NEUT%': ['HEM-009'],
  'NEU%': ['HEM-009'],
  'DIFF-LIM': ['HEM-010'],
  'LYMPH%': ['HEM-010'],
  'LYM%': ['HEM-010'],
  'DIFF-MON': ['HEM-011'],
  'MONO%': ['HEM-011'],
  'MON%': ['HEM-011'],
  LED: ['HEM-012'],
  ESR: ['HEM-012'],

  // Kimia Klinik (DiaSys respons 910 & Mindray BS-240)
  GDP: ['KIM-001'],
  GDS: ['KIM-001', 'KIM-002'],
  GLU: ['KIM-001', 'KIM-002'],
  'GLU-G': ['KIM-001', 'KIM-002'],
  G2PP: ['KIM-002'],
  HBA1C: ['KIM-003'],
  CHOL: ['KIM-004'],
  CHO: ['KIM-004'],
  TC: ['KIM-004'],
  TG: ['KIM-005'],
  TRI: ['KIM-005'],
  TRIG: ['KIM-005'],
  UREUM: ['KIM-006'],
  URE: ['KIM-006'],
  UREA: ['KIM-006'],
  KREA: ['KIM-007'],
  CRE: ['KIM-007'],
  CREA: ['KIM-007'],
  'CREA-S': ['KIM-007'],
  SGOT: ['KIM-008'],
  AST: ['KIM-008'],
  SGPT: ['KIM-009'],
  ALT: ['KIM-009'],

  // Imunologi (SD Biosensor F200)
  TSH: ['TSH'],

  // Urine Lengkap (Mindray UA-600T)
  'U-LEU': ['URI-004'],
  'U-NIT': ['URI-005'],
  'U-PH': ['URI-006'],
  'U-URO': ['URI-007'],
  'U-PROT': ['URI-008'],
  'U-BLD': ['URI-009'],
  'U-GLU': ['URI-010'],
  'U-BJ': ['URI-011'],
  'U-KET': ['URI-012'],
  'U-BIL': ['URI-013'],
};

const THOUSANDS_INTEGER_KODES = new Set(['HEM-002', 'HEM-005']);
const ROUNDED_INTEGER_KODES = new Set(['HEM-006', 'HEM-007', 'HEM-008', 'HEM-009', 'HEM-010', 'HEM-011']);
const ITEM_UPDATABLE_STATUSES = new Set(['', 'Belum', 'Sampel diterima', 'Dalam pemeriksaan']);

const MCUHAJI_KODE_TO_LIS_CODE: Record<string, string> = {
  // Kimia Klinik
  'KIM-001': 'GDP',
  'KIM-002': 'G2PP',
  'KIM-003': 'HBA1C',
  'KIM-004': 'CHOL',
  'KIM-005': 'TG',
  'KIM-006': 'UREUM',
  'KIM-007': 'KREA',
  'KIM-008': 'SGOT',
  'KIM-009': 'SGPT',
  // Hematologi
  'HEM-001': 'HB',
  'HEM-002': 'LEU',
  'HEM-003': 'ERI',
  'HEM-004': 'HT',
  'HEM-005': 'TROM',
  'HEM-006': 'DIFF-BAS',
  'HEM-007': 'DIFF-EOS',
  'HEM-008': 'DIFF-BAT',
  'HEM-009': 'DIFF-NEU',
  'HEM-010': 'DIFF-LIM',
  'HEM-011': 'DIFF-MON',
  'HEM-012': 'LED',
  // Urine Lengkap
  'URI-004': 'U-LEU',
  'URI-005': 'U-NIT',
  'URI-006': 'U-PH',
  'URI-007': 'U-URO',
  'URI-008': 'U-PROT',
  'URI-009': 'U-BLD',
  'URI-010': 'U-GLU',
  'URI-011': 'U-BJ',
  'URI-012': 'U-KET',
  'URI-013': 'U-BIL',
  TSH: 'TSH',
};

function mapMcuItemToLisCode(item: McuHajiPemeriksaanItem): string | null {
  const kode = (item.kode ?? '').trim().toUpperCase();
  if (kode && MCUHAJI_KODE_TO_LIS_CODE[kode]) {
    return MCUHAJI_KODE_TO_LIS_CODE[kode];
  }
  const nama = (item.nama ?? '').trim().toLowerCase();
  if (!nama) return kode || null;
  if (nama.includes('glukosa puasa') || nama.includes('gdp')) return 'GDP';
  if (nama.includes('2 jam') || nama.includes('2 jpp') || nama.includes('g2pp')) return 'G2PP';
  if (nama.includes('glukosa') || nama.includes('gula darah')) return 'GDS';
  if (nama.includes('kolesterol total')) return 'CHOL';
  if (nama.includes('hdl')) return 'HDL';
  if (nama.includes('ldl')) return 'LDL';
  if (nama.includes('trigliserida')) return 'TG';
  if (nama.includes('ureum') || nama.includes('urea')) return 'UREUM';
  if (nama.includes('kreatinin') || nama.includes('creatinin')) return 'KREA';
  if (nama.includes('asam urat') || nama.includes('uric acid')) return 'AU';
  if (nama.includes('sgot') || nama.includes('ast')) return 'SGOT';
  if (nama.includes('sgpt') || nama.includes('alt')) return 'SGPT';
  if (nama.includes('protein total')) return 'TP';
  if (nama.includes('albumin') && !nama.includes('mikro')) return 'ALB';
  if (nama.includes('bilirubin total')) return 'BILT';
  if (nama.includes('bilirubin direk') || nama.includes('bilirubin direct')) return 'BILD';
  if (nama.includes('alkali fosfatase') || nama === 'alp') return 'ALP';
  if (nama.includes('gamma gt') || nama === 'ggt') return 'GGT';
  if (nama.includes('hba1c')) return 'HBA1C';
  // Urine chemistry fallback when MCUPemeriksaanItem.kode is blank
  if (nama.includes('leukosit (kimia)') || nama.includes('leukosit esterase')) return 'U-LEU';
  if (nama === 'nitrit' || nama.includes('nitrit')) return 'U-NIT';
  if (nama === 'ph' || nama.includes('ph urin')) return 'U-PH';
  if (nama.includes('urobilinogen')) return 'U-URO';
  if (nama.includes('protein urin') || nama === 'protein') return 'U-PROT';
  if (nama.includes('blood') || nama.includes('darah urin')) return 'U-BLD';
  if (nama.includes('glukosa urin') || nama === 'gluko') return 'U-GLU';
  if (nama.includes('berat jenis')) return 'U-BJ';
  if (nama.includes('keton')) return 'U-KET';
  if (nama === 'bilirubin' || nama.includes('bilirubin urin')) return 'U-BIL';
  if (nama === 'led' || nama.includes('laju endap') || nama === 'esr') return 'LED';
  return kode || null;
}

function mapMcuSampleTypeCode(sampleType?: string, barcode?: string): string {
  const s = `${sampleType ?? ''} ${barcode ?? ''}`.toLowerCase();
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

export function mapToMcuHajiFlag(rawFlag?: string): McuHajiFlag {
  const raw = (rawFlag ?? '').trim().toUpperCase();
  if (!raw) return 'Normal';
  const tokens = raw.split('~').map((t) => t.trim()).filter(Boolean);
  for (const f of tokens) {
    if (f === 'KRITIS' || f === 'CRITICAL' || f === 'PANIC' || f === 'LL' || f === 'HH' || f === '<<' || f === '>>') {
      return 'Critical';
    }
  }
  for (const f of tokens) {
    if (f === 'H' || f === '>') return 'H';
    if (f === 'L' || f === '<') return 'L';
  }
  for (const f of tokens) {
    if (f === 'A' || f === 'POS' || f === '*') return 'Abnormal';
  }
  return 'Normal';
}

function formatIndonesianInteger(num: number): string {
  const rounded = Math.round(num);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatMcuHajiValue(mcuKode: string, rawValue: string): string {
  const trimmed = rawValue.trim();
  const normalizedNumStr = trimmed.replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(normalizedNumStr)) {
    return trimmed;
  }
  const num = Number(normalizedNumStr);
  if (!Number.isFinite(num)) return trimmed;

  const kodeUpper = mcuKode.trim().toUpperCase();
  if (THOUSANDS_INTEGER_KODES.has(kodeUpper)) {
    return formatIndonesianInteger(num);
  }
  if (ROUNDED_INTEGER_KODES.has(kodeUpper)) {
    return String(Math.round(num));
  }
  // Decimal values use Indonesian comma separator (e.g. "13.7" -> "13,7")
  return normalizedNumStr.replace('.', ',');
}

export function pickGenderNormalRange(normalRange?: string, gender?: 'L' | 'P'): string {
  const raw = (normalRange ?? '').trim();
  if (!raw || !gender) return raw;
  // Matches e.g. "L= 13,2 – 17,3, P= 11,7 – 15,5" or "L ≤ 45, P ≤ 34"
  const parts = raw.split(/,\s*(?=[LP]\s*[=≤<>:])/i);
  if (parts.length < 2) return raw;
  const targetPrefix = gender.toUpperCase();
  const matched = parts.find((p) => new RegExp(`^${targetPrefix}\\s*[=≤<>:]`, 'i').test(p.trim()));
  return matched ? matched.trim() : raw;
}

export function normalizePersonName(name: string): string {
  return name
    .toUpperCase()
    .replace(/[.,;:'"`()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

/**
 * Computes name similarity (0..1) and edit distance between an analyzer-typed name and a registered name.
 * Handles both full names ("EVA FITRIATIN" vs "EVA FITRIYATIN") and truncated prefixes
 * ("ASEP GUMILR" vs "ASEP GUMILAR DRS MSI").
 */
export function comparePersonNames(
  inputName: string,
  registeredName: string
): { similarity: number; distance: number } {
  const a = normalizePersonName(inputName);
  const b = normalizePersonName(registeredName);
  if (!a || !b) return { similarity: 0, distance: Math.max(a.length, b.length) };
  if (a === b) return { similarity: 1, distance: 0 };

  const fullDist = levenshteinDistance(a, b);
  const fullSim = 1 - fullDist / Math.max(a.length, b.length);

  // Also compare against word-aligned / length-matched prefix when registered name is longer (22-char analyzer truncation)
  let bestDist = fullDist;
  let bestSim = fullSim;
  const aWords = a.split(' ').filter(Boolean);
  const bWords = b.split(' ').filter(Boolean);

  if (b.length > a.length && a.length >= 5) {
    const prefixB = b.slice(0, a.length).trim();
    const pDist = levenshteinDistance(a, prefixB);
    const pSim = 1 - pDist / Math.max(a.length, prefixB.length);
    if (pSim > bestSim) {
      bestSim = pSim;
      bestDist = pDist;
    }
    if (bWords.length > aWords.length) {
      const bFirstWords = bWords.slice(0, aWords.length).join(' ');
      const wDist = levenshteinDistance(a, bFirstWords);
      const wSim = 1 - wDist / Math.max(a.length, bFirstWords.length);
      if (wSim > bestSim) {
        bestSim = wSim;
        bestDist = wDist;
      }
    }
  }

  // Handle abbreviated single-letter initials in ANY position:
  // e.g., "DEDEH S" -> "DEDEH SETIAWATI", "DENI M RAMDANI" -> "DENI MUHAMAD RAMDANI", "M RAMDANI" -> "MUHAMAD RAMDANI"
  if (aWords.length >= 2 && bWords.length >= aWords.length) {
    let hasInitial = false;
    let allInitialsMatch = true;
    const aNonInitial: string[] = [];
    const bNonInitial: string[] = [];
    for (let i = 0; i < aWords.length; i++) {
      const aw = aWords[i];
      const bw = bWords[i];
      if (aw.length === 1) {
        hasInitial = true;
        if (!bw.startsWith(aw)) {
          allInitialsMatch = false;
          break;
        }
      } else {
        aNonInitial.push(aw);
        bNonInitial.push(bw);
      }
    }
    if (hasInitial && allInitialsMatch && aNonInitial.length >= 1) {
      const aFull = aNonInitial.join(' ');
      const bFull = bNonInitial.join(' ');
      if (aFull.length >= 3 && bFull.length >= 3) {
        const initDist = levenshteinDistance(aFull, bFull);
        const initSim = 1 - initDist / Math.max(aFull.length, bFull.length);
        if (initSim > bestSim) {
          bestSim = initSim;
          bestDist = initDist;
        }
      }
    }
  }

  return { similarity: bestSim, distance: bestDist };
}

export type GlucosePhaseHint = 'GDP' | 'G2PP' | 'GDS';

/**
 * Parses analyzer-typed Sample IDs with optional glucose phase tags (2PP, 2JPP, G2PP, GDP, PUASA)
 * and optional trailing sequence digits (e.g., "ASEP MULYANA 037", "ELA N 2PP", "SRI SULASTRI 2JPP").
 * Strips glucose phase tags FIRST so "2PP"/"2JPP" is never misinterpreted as sequence "002".
 */
/**
 * Barcode label ringkas MCU Haji (tanpa awalan "MCU-" dan/atau tanpa tanda hubung):
 *  - "14481812018"       -> { nomorRegistrasi: "MCU-1448-1812-018" }
 *  - "144823120052"      -> { nomorRegistrasi: "MCU-1448-2312-005", glucosePhase: "G2PP" } (akhiran 1 digit "2" = Glukosa 2 Jam PP)
 *  - "14482312005-2PP"   -> { nomorRegistrasi: "MCU-1448-2312-005", glucosePhase: "G2PP" }
 *  - "1448181201801"     -> { nomorRegistrasi: "MCU-1448-1812-018" } (2 digit nomor tabung)
 *  - "14481812018SERUM"  -> { nomorRegistrasi: "MCU-1448-1812-018" }
 *  - "1448-1812-018" / "448-1812-018" -> { nomorRegistrasi: "MCU-1448-1812-018" }
 * Mengembalikan null bila bukan format MCU Haji atau tanggal DDMM tidak sah.
 */
export function parseCompactMcuHajiBarcode(
  sampleId: string
): { nomorRegistrasi: string; glucosePhase?: 'G2PP' } | null {
  const id = sampleId.trim().toUpperCase();
  if (!id || /^(MCU|PM|LK)-/i.test(id)) return null;

  const is2ppTag = (tail: string | undefined): boolean => {
    if (!tail) return false;
    const t = tail.trim();
    return /^2(?:\s+.*)?$/.test(t) || /^-?(?:G?2J?PP)(?:\s+.*)?$/i.test(t) || /\b(?:G?2J?PP)\b/i.test(t);
  };

  // 1. Format ber-strip tanpa awalan MCU-: "1448-1812-018" atau "448-1812-018" (+ opsional "-2PP" / "-SERUM" / spasi + nama)
  const dashed = /^(1[45]\d{2}|[45]\d{2})-(\d{2})(\d{2})-(\d{3})(?:(-[A-Z0-9]+|\s+.*))?$/.exec(id);
  if (dashed) {
    const hijri = dashed[1].length === 3 ? `1${dashed[1]}` : dashed[1];
    const day = Number(dashed[2]);
    const month = Number(dashed[3]);
    if (day < 1 || day > 31 || month < 1 || month > 12) return null;
    const nomorRegistrasi = `MCU-${hijri}-${dashed[2]}${dashed[3]}-${dashed[4]}`;
    return is2ppTag(dashed[5]) ? { nomorRegistrasi, glucosePhase: 'G2PP' } : { nomorRegistrasi };
  }

  // 2. Format angka ringkas tanpa strip:
  //    - 11 digit: "14482312005" (normal)
  //    - 12 digit berakhiran "2": "144823120052" (khusus tabung Glukosa 2 Jam PP)
  //    - 13 digit (2 digit tabung): "1448181201801"
  //    - Akhiran kode spesimen / 2PP / spasi + nama: "14482312005-2PP", "14482312005 EUIS 005"
  const compact = /^(1[45]\d{2})(\d{2})(\d{2})(\d{3})(2(?:\s+.*)?|-?G?2J?PP(?:\s+.*)?|\d{2}|-?[A-Z][A-Z0-9-]*|\s+.*)?$/.exec(id);
  if (!compact) return null;
  const day = Number(compact[2]);
  const month = Number(compact[3]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  const nomorRegistrasi = `MCU-${compact[1]}-${compact[2]}${compact[3]}-${compact[4]}`;
  return is2ppTag(compact[5]) ? { nomorRegistrasi, glucosePhase: 'G2PP' } : { nomorRegistrasi };
}

export function parseCompactMcuHajiSampleId(sampleId: string): string | null {
  return parseCompactMcuHajiBarcode(sampleId)?.nomorRegistrasi ?? null;
}

/**
 * Formats a full MCU Haji registration number (e.g. "MCU-1448-2312-005") into the
 * compact physical tube barcode printed by Base44:
 *  - Regular morning tube: "14482312005" (11 digits)
 *  - 2 JPP tube (when only Glukosa 2 Jam PP remains): "144823120052" (12 digits, trailing "2")
 */
export function formatCompactMcuHajiBarcode(nomorRegistrasi: string, is2ppOnly = false): string {
  const m = /^(?:MCU|PM)-(1[45]\d{2})-(\d{4})-(\d{3})$/i.exec(nomorRegistrasi.trim());
  if (!m) return nomorRegistrasi.trim();
  const base = `${m[1]}${m[2]}${m[3]}`;
  return is2ppOnly ? `${base}2` : base;
}

const CHEMISTRY_LIS_CODES = new Set([
  'GDP', 'GDS', 'G2PP', 'CHOL', 'TG', 'HDL', 'LDL',
  'UREUM', 'KREA', 'AU', 'SGOT', 'SGPT', 'TP', 'ALB', 'BILT', 'BILD', 'ALP', 'GGT',
]);

export function parseNameAndSeqSampleId(sampleId: string): {
  namePart: string;
  seqDigits?: string;
  glucosePhase?: GlucosePhaseHint;
} {
  let working = sampleId.trim();
  let glucosePhase: GlucosePhaseHint | undefined;

  // Strip leading/trailing glucose phase markers (e.g. "2PP", "2JPP", "2 JPP", "2 JAM PP", "G2PP", "GD2PP", "GDP", "PUASA", "GDS")
  const g2ppRe = /(?:^|[\s_-]+)(?:GD?2\s*J?PP|2\s*JAM\s*PP|2\s*J?PP|(?<=[\s_-])PP)(?:$|[\s_-]+)/i;
  const gdpRe = /(?:^|[\s_-]+)(?:GDP|GD\s*PUASA|PUASA)(?:$|[\s_-]+)/i;
  const gdsRe = /(?:^|[\s_-]+)(?:GDS|SEWAKTU)(?:$|[\s_-]+)/i;

  if (g2ppRe.test(working)) {
    glucosePhase = 'G2PP';
    working = working.replace(new RegExp(g2ppRe.source, 'gi'), ' ').trim();
  } else if (gdpRe.test(working)) {
    glucosePhase = 'GDP';
    working = working.replace(new RegExp(gdpRe.source, 'gi'), ' ').trim();
  } else if (gdsRe.test(working)) {
    glucosePhase = 'GDS';
    working = working.replace(new RegExp(gdsRe.source, 'gi'), ' ').trim();
  }

  // Supports trailing sequence with optional 1-2 letter suffix (e.g. "ASEP MULYANA 037", "DEDEH S 22A", "MASLIHATI 24 A", "NATI 017AB")
  const match = /^(.+?)[\s_-]+(\d{1,4})(?:\s*[A-Za-z]{1,2})?$/.exec(working);
  const out: { namePart: string; seqDigits?: string; glucosePhase?: GlucosePhaseHint } = match
    ? {
        namePart: normalizePersonName(match[1]),
        seqDigits: match[2].padStart(3, '0'),
      }
    : { namePart: normalizePersonName(working) };
  if (glucosePhase) {
    out.glucosePhase = glucosePhase;
  }
  return out;
}

function matchesInitialAbbreviation(inputName: string, registeredName: string): boolean {
  const aWords = normalizePersonName(inputName).split(' ').filter(Boolean);
  const bWords = normalizePersonName(registeredName).split(' ').filter(Boolean);
  if (aWords.length < 2 || bWords.length < aWords.length) return false;
  let hasInitial = false;
  for (let i = 0; i < aWords.length; i++) {
    const aw = aWords[i];
    const bw = bWords[i];
    if (aw.length === 1) {
      hasInitial = true;
      if (!bw.startsWith(aw)) return false;
    } else if (aw !== bw) {
      return false;
    }
  }
  return hasInitial;
}

const GLUCOSE_CODES = new Set(['GDS', 'GDP', 'G2PP', 'GLU', 'GLU-G', 'GLUCOSE', 'GLU-HK', 'GLU-O']);

function isGlucoseItem(item: NormalizedResultItem): boolean {
  const codes = [item.lisCode, item.rawCode, ...(item.lisCodeAliases ?? [])].map((c) => c.trim().toUpperCase());
  return codes.some((c) => GLUCOSE_CODES.has(c) || c.startsWith('GLUCOSE'));
}

function getCandidateMcuKodes(
  item: NormalizedResultItem,
  glucosePhase?: GlucosePhaseHint
): { mappedKodes: string[]; fallbackNames: string[] } {
  if (glucosePhase && isGlucoseItem(item)) {
    if (glucosePhase === 'G2PP') {
      return { mappedKodes: ['KIM-002'], fallbackNames: ['G2PP', 'GLUKOSA 2 JAM PP'] };
    }
    if (glucosePhase === 'GDP') {
      return { mappedKodes: ['KIM-001'], fallbackNames: ['GDP', 'GLUKOSA PUASA'] };
    }
  }

  const mapped = new Set<string>();
  const fallback = new Set<string>();
  const addCode = (c?: string) => {
    if (!c) return;
    const upper = c.trim().toUpperCase();
    if (!upper) return;
    const mcuList = CODE_TO_MCUHAJI_KODES[upper];
    if (mcuList) {
      for (const m of mcuList) mapped.add(m.toUpperCase());
    }
    fallback.add(upper);
  };
  addCode(item.lisCode);
  addCode(item.rawCode);
  for (const a of item.lisCodeAliases ?? []) addCode(a);
  return {
    mappedKodes: Array.from(mapped),
    fallbackNames: Array.from(fallback),
  };
}

function buildEntityUrl(baseUrl: string, entity: string, id?: string, query?: Record<string, unknown>, limit = 100): string {
  const base = baseUrl.replace(/\/$/, '');
  let url = id ? `${base}/${entity}/${encodeURIComponent(id)}` : `${base}/${entity}`;
  const params = new URLSearchParams();
  if (query && Object.keys(query).length > 0) {
    params.set('q', JSON.stringify(query));
  }
  if (!id) {
    params.set('limit', String(limit));
  }
  const qs = params.toString();
  if (qs) url += `?${qs}`;
  return url;
}

function extractIsoDateFromCompletedAt(completedAt?: string): string | undefined {
  if (!completedAt) return undefined;
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(completedAt.trim());
  if (!m) return undefined;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export class McuHajiAdapter {
  private masterTestsCache: { fetchedAt: number; list: McuHajiMasterTest[] } | null = null;
  private jemaahCache: { fetchedAt: number; list: McuHajiJemaah[] } | null = null;

  private async getMasterTests(baseUrl: string, fetchJson: McuHajiFetchFn): Promise<McuHajiMasterTest[]> {
    const now = Date.now();
    if (this.masterTestsCache && now - this.masterTestsCache.fetchedAt < 5 * 60_000) {
      return this.masterTestsCache.list;
    }
    const res = await fetchJson(buildEntityUrl(baseUrl, 'MasterTest', undefined, undefined, 200), { method: 'GET' });
    const list = extractList<McuHajiMasterTest>(res.json);
    this.masterTestsCache = { fetchedAt: now, list };
    return list;
  }

  private async getAllJemaah(baseUrl: string, fetchJson: McuHajiFetchFn): Promise<McuHajiJemaah[]> {
    const now = Date.now();
    if (this.jemaahCache && now - this.jemaahCache.fetchedAt < 60_000) {
      return this.jemaahCache.list;
    }
    const res = await fetchJson(buildEntityUrl(baseUrl, 'JemaahHaji', undefined, undefined, 2000), { method: 'GET' });
    const list = extractList<McuHajiJemaah>(res.json);
    this.jemaahCache = { fetchedAt: now, list };
    return list;
  }

  private async resolveRegistration(
    baseUrl: string,
    sampleId: string,
    completedDateIso: string | undefined,
    fetchJson: McuHajiFetchFn,
    allowNameAndFuzzyFallback = true
  ): Promise<{
    pendaftaran: McuHajiPendaftaran;
    jemaah?: McuHajiJemaah;
    sample?: McuHajiSample;
    fuzzyMatchNote?: string;
  } | null> {
    const cleanId = sampleId.trim();
    if (!cleanId) return null;

    // 1. Exact match by Sample.sample_code (e.g., "MCU-1448-0912-037-EDTA" or "MCU-1448-0912-037-SERUM")
    const sampRes = await fetchJson(buildEntityUrl(baseUrl, 'Sample', undefined, { sample_code: cleanId }, 10), {
      method: 'GET',
    });
    const samples = extractList<McuHajiSample>(sampRes.json);
    if (samples.length > 0) {
      const sample = samples[0];
      const pendId = sample.pendaftaran_id || sample.registration_id;
      if (pendId) {
        const pRes = await fetchJson(buildEntityUrl(baseUrl, 'PendaftaranMCU', pendId), { method: 'GET' });
        const pendaftaran = pRes.json as McuHajiPendaftaran | null;
        if (pendaftaran?.id) {
          let jemaah: McuHajiJemaah | undefined;
          if (pendaftaran.jemaah_id) {
            const jRes = await fetchJson(buildEntityUrl(baseUrl, 'JemaahHaji', pendaftaran.jemaah_id), { method: 'GET' });
            jemaah = (jRes.json as McuHajiJemaah | null) ?? undefined;
          }
          return { pendaftaran, jemaah, sample };
        }
      }
    }

    // 2. Exact match by PendaftaranMCU.nomor_registrasi or id_pendaftaran (e.g., "MCU-1448-0912-037")
    //    Also supports tube-suffixed barcodes (e.g. "MCU-1448-0912-037-SERUM") and compact numeric/short
    //    MCU Haji barcodes (e.g. "14481812018", "1448-1812-018", "448-1812-018").
    const regCandidates = [cleanId];
    const suffixMatch = /^((?:MCU|PM)-[^-]+-\d+-\d+)-[A-Z0-9]+$/i.exec(cleanId);
    if (suffixMatch && suffixMatch[1] && !regCandidates.includes(suffixMatch[1])) {
      regCandidates.push(suffixMatch[1]);
    }
    const compactMcu = parseCompactMcuHajiSampleId(cleanId);
    if (compactMcu) {
      if (!regCandidates.includes(compactMcu)) regCandidates.push(compactMcu);
      const pmVariant = compactMcu.replace(/^MCU-/, 'PM-');
      if (!regCandidates.includes(pmVariant)) regCandidates.push(pmVariant);
    }
    for (const candidateReg of regCandidates) {
      for (const field of ['nomor_registrasi', 'id_pendaftaran'] as const) {
        const pRes = await fetchJson(
          buildEntityUrl(baseUrl, 'PendaftaranMCU', undefined, { [field]: candidateReg }, 10),
          { method: 'GET' }
        );
        const pends = extractList<McuHajiPendaftaran>(pRes.json);
        if (pends.length > 0) {
          const pendaftaran = pends[0];
          let jemaah: McuHajiJemaah | undefined;
          if (pendaftaran.jemaah_id) {
            const jRes = await fetchJson(buildEntityUrl(baseUrl, 'JemaahHaji', pendaftaran.jemaah_id), { method: 'GET' });
            jemaah = (jRes.json as McuHajiJemaah | null) ?? undefined;
          }
          return { pendaftaran, jemaah };
        }
      }
    }

    if (!allowNameAndFuzzyFallback) return null;

    // 3. Name + optional trailing sequence (e.g. "ASEP MULYANA 037", "ELA N 2PP", "NUNUG 2PP", "TATSA 2JPP")
    const { namePart, seqDigits } = parseNameAndSeqSampleId(cleanId);
    if (!namePart || namePart.length < 3) return null;

    const allJemaah = await this.getAllJemaah(baseUrl, fetchJson);
    const exactMatches = allJemaah.filter((j) => normalizePersonName(j.nama_jemaah || '') === namePart);
    const exactIdSet = new Set(exactMatches.map((j) => j.id));
    const nonExactPrefixMatches = allJemaah.filter((j) => {
      if (exactIdSet.has(j.id)) return false;
      const jName = normalizePersonName(j.nama_jemaah || '');
      return (
        jName.startsWith(`${namePart} `) ||
        (jName.length >= 4 && namePart.startsWith(`${jName} `)) ||
        matchesInitialAbbreviation(namePart, jName)
      );
    });

    const fetchRegistrationsForJemaahList = async (list: McuHajiJemaah[]) => {
      const out: Array<{ pendaftaran: McuHajiPendaftaran; jemaah: McuHajiJemaah }> = [];
      for (const j of list.slice(0, 25)) {
        const pRes = await fetchJson(
          buildEntityUrl(baseUrl, 'PendaftaranMCU', undefined, { jemaah_id: j.id }, 20),
          { method: 'GET' }
        );
        const pends = extractList<McuHajiPendaftaran>(pRes.json);
        for (const p of pends) {
          if (seqDigits) {
            const reg = (p.nomor_registrasi || '').trim();
            const pid = (p.id_pendaftaran || '').trim();
            if (reg.endsWith(`-${seqDigits}`) || pid.endsWith(`-${seqDigits}`)) {
              out.push({ pendaftaran: p, jemaah: j });
            }
          } else {
            out.push({ pendaftaran: p, jemaah: j });
          }
        }
      }
      return out;
    };

    const isActiveReg = (p: McuHajiPendaftaran): boolean => {
      const st = (p.status ?? '').trim().toLowerCase();
      return st !== 'selesai' && st !== 'batal';
    };

    // Clinical guard:
    // - Without a sequence number (e.g. "EUIS 2JPP"), prefer active exact matches first.
    // - If exact matches are ONLY old completed/cancelled registrations (e.g. single-word "EUIS" Selesai 16/12),
    //   check active prefix/initial matches (e.g. today's "EUIS SADIAH" Sudah Terdaftar 23/12) instead of
    //   blindly locking onto the old completed patient.
    // - Never attach a prefix-only sample like "CUCU 2PP" to an unrelated completed registration.
    const exactCandidates = exactMatches.length > 0 ? await fetchRegistrationsForJemaahList(exactMatches) : [];
    const activeExact = exactCandidates.filter((c) => isActiveReg(c.pendaftaran));

    let pool: Array<{ pendaftaran: McuHajiPendaftaran; jemaah: McuHajiJemaah }> = [];
    if (seqDigits) {
      if (exactCandidates.length > 0) {
        pool = exactCandidates;
      } else if (nonExactPrefixMatches.length > 0) {
        pool = await fetchRegistrationsForJemaahList(nonExactPrefixMatches);
      }
    } else if (activeExact.length > 0) {
      pool = activeExact;
    } else {
      const prefixCandidates =
        nonExactPrefixMatches.length > 0 ? await fetchRegistrationsForJemaahList(nonExactPrefixMatches) : [];
      const activePrefix = prefixCandidates.filter((c) => isActiveReg(c.pendaftaran));
      if (activePrefix.length > 0) {
        pool = activePrefix;
      } else if (exactCandidates.length > 0) {
        pool = exactCandidates;
      }
    }

    if (pool.length === 1) {
      return pool[0];
    }

    if (pool.length > 1) {
      if (completedDateIso) {
        const byDate = pool.filter((c) => c.pendaftaran.tanggal_registrasi === completedDateIso);
        if (byDate.length === 1) return byDate[0];
        if (byDate.length > 1) pool = byDate;
      }
      const uniqueJemaahIds = new Set(pool.map((c) => c.jemaah.id));
      if (uniqueJemaahIds.size === 1) {
        pool.sort((a, b) =>
          (b.pendaftaran.tanggal_registrasi || '').localeCompare(a.pendaftaran.tanggal_registrasi || '')
        );
        return pool[0];
      }
      const desc = pool
        .slice(0, 5)
        .map((c) => `${c.jemaah.nama_jemaah} (${c.pendaftaran.nomor_registrasi})`)
        .join(', ');
      throw new Error(
        `Sample '${cleanId}' cocok ke lebih dari 1 jemaah di MCU Haji (${desc}). Gunakan nomor registrasi penuh (MCU-...) agar tidak tertukar.`
      );
    }

    // 4. Safe fuzzy match for minor typing typos — ONLY when trailing 3-digit sequence (e.g. -002) is present!
    // Clinical guard: requires exact sequence suffix match + name similarity >= 0.80 + edit distance <= 2 (or <= 3 for long names >= 14 chars)
    // AND strictly 1 unambiguous patient match.
    if (seqDigits && namePart.length >= 4) {
      const maxDist = namePart.length >= 14 ? 3 : 2;
      const scoredJemaah = allJemaah
        .map((j) => {
          const cmp = comparePersonNames(namePart, j.nama_jemaah || '');
          return { jemaah: j, similarity: cmp.similarity, distance: cmp.distance };
        })
        .filter((x) => x.similarity >= 0.8 && x.distance <= maxDist)
        .sort((a, b) => b.similarity - a.similarity || a.distance - b.distance);

      const fuzzyCandidates: Array<{
        pendaftaran: McuHajiPendaftaran;
        jemaah: McuHajiJemaah;
        similarity: number;
        distance: number;
      }> = [];

      for (const item of scoredJemaah.slice(0, 10)) {
        const pRes = await fetchJson(
          buildEntityUrl(baseUrl, 'PendaftaranMCU', undefined, { jemaah_id: item.jemaah.id }, 20),
          { method: 'GET' }
        );
        const pends = extractList<McuHajiPendaftaran>(pRes.json);
        for (const p of pends) {
          const reg = (p.nomor_registrasi || '').trim();
          const pid = (p.id_pendaftaran || '').trim();
          if (reg.endsWith(`-${seqDigits}`) || pid.endsWith(`-${seqDigits}`)) {
            fuzzyCandidates.push({
              pendaftaran: p,
              jemaah: item.jemaah,
              similarity: item.similarity,
              distance: item.distance,
            });
          }
        }
      }

      if (fuzzyCandidates.length > 0) {
        let pool = fuzzyCandidates;
        if (completedDateIso) {
          const sameDate = pool.filter((c) => c.pendaftaran.tanggal_registrasi === completedDateIso);
          if (sameDate.length > 0) pool = sameDate;
        }
        pool.sort((a, b) => b.similarity - a.similarity || a.distance - b.distance);

        const uniqueJemaahIds = new Set(pool.map((c) => c.jemaah.id));
        if (uniqueJemaahIds.size === 1) {
          const winner = pool[0];
          return {
            pendaftaran: winner.pendaftaran,
            jemaah: winner.jemaah,
            fuzzyMatchNote: `Cocok fuzzy (alat: "${cleanId}" -> LIS: "${winner.jemaah.nama_jemaah}" / ${winner.pendaftaran.nomor_registrasi}), cek manual`,
          };
        }

        // Multiple different jemaah passed fuzzy filter with same seq -> only accept if top match is clearly stronger, else reject safely!
        const top = pool[0];
        const runnerUp = pool.find((c) => c.jemaah.id !== top.jemaah.id)!;
        if (top.similarity - runnerUp.similarity >= 0.12) {
          return {
            pendaftaran: top.pendaftaran,
            jemaah: top.jemaah,
            fuzzyMatchNote: `Cocok fuzzy (alat: "${cleanId}" -> LIS: "${top.jemaah.nama_jemaah}" / ${top.pendaftaran.nomor_registrasi}), cek manual`,
          };
        }

        const desc = pool
          .slice(0, 5)
          .map((c) => `${c.jemaah.nama_jemaah} (${c.pendaftaran.nomor_registrasi})`)
          .join(', ');
        throw new Error(
          `Sample '${cleanId}' mirip dengan lebih dari 1 jemaah di MCU Haji (${desc}). Gunakan tombol Koreksi ID di dashboard agar tidak salah pasien.`
        );
      }
    }

    return null;
  }

  async deliverMessage(
    cfg: LisConfig,
    msg: NormalizedLabMessage,
    fetchJson: McuHajiFetchFn
  ): Promise<{ writtenCount: number; skippedLockedCount: number; nomorRegistrasi: string }> {
    const baseUrl = cfg.base44ApiBaseUrl;
    if (!baseUrl) {
      throw new Error('base44ApiBaseUrl belum dikonfigurasi di config/instruments.json');
    }

    const isHematology = HEMATOLOGY_DRIVERS.has(msg.driver);
    if (isHematology) {
      const decision = classifySampleForHematology(msg.sampleId, msg.patientName, msg.isQc);
      if (decision.skip) {
        return { writtenCount: 0, skippedLockedCount: 0, nomorRegistrasi: 'SKIPPED' };
      }
    }

    const hemSummary = isHematology ? extractHematologyRowFromMessage(msg).row : null;
    const firstCompletedAt = msg.items.find((i) => i.completedAt)?.completedAt;
    const completedDateIso = extractIsoDateFromCompletedAt(firstCompletedAt);

    const resolved = await this.resolveRegistration(baseUrl, msg.sampleId, completedDateIso, fetchJson);
    if (!resolved) {
      throw new Error(
        `Pendaftaran/Sample '${msg.sampleId}' tidak ditemukan di MCU Haji Base44 (cek Sample.sample_code, PendaftaranMCU.nomor_registrasi, atau Nama + 3 digit nomor urut)`
      );
    }

    const { pendaftaran, jemaah, sample, fuzzyMatchNote } = resolved;
    const gender = jemaah?.jenis_kelamin ?? sample?.jenis_kelamin;
    const patientName = jemaah?.nama_jemaah ?? sample?.patient_name ?? msg.patientName ?? msg.sampleId;
    const puskesmas = pendaftaran.puskesmas_pengirim ?? jemaah?.puskesmas ?? sample?.puskesmas ?? '';

    const [masterTests, itemsRes, existingRes] = await Promise.all([
      this.getMasterTests(baseUrl, fetchJson),
      fetchJson(buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', undefined, { pendaftaran_id: pendaftaran.id }, 200), {
        method: 'GET',
      }),
      fetchJson(buildEntityUrl(baseUrl, 'TestResult', undefined, { registration_id: pendaftaran.id }, 200), {
        method: 'GET',
      }),
    ]);

    const mcuItems = extractList<McuHajiPemeriksaanItem>(itemsRes.json);
    const existingResults = extractList<McuHajiTestResult>(existingRes.json);

    const masterById = new Map(masterTests.map((t) => [t.id, t]));
    const masterByKode = new Map(
      masterTests.filter((t) => t.kode).map((t) => [String(t.kode).trim().toUpperCase(), t])
    );
    const masterByName = new Map(masterTests.map((t) => [t.name.trim().toUpperCase(), t]));

    const existingByTestId = new Map<string, McuHajiTestResult>();
    const existingByName = new Map<string, McuHajiTestResult>();
    for (const r of existingResults) {
      if (r.test_id) existingByTestId.set(r.test_id, r);
      if (r.test_name) existingByName.set(r.test_name.trim().toUpperCase(), r);
    }

    let writtenCount = 0;
    let skippedLockedCount = 0;
    const nowIso = new Date().toISOString();
    const targetStatus = cfg.mcuHajiResultStatus ?? 'Draft';
    const compactBarcodeInfo = parseCompactMcuHajiBarcode(msg.sampleId);
    const { glucosePhase: nameGlucosePhase } = parseNameAndSeqSampleId(msg.sampleId);
    const glucosePhase = compactBarcodeInfo?.glucosePhase ?? nameGlucosePhase;

    const resolveEffectiveMcuKode = (mi: McuHajiPemeriksaanItem): string => {
      const direct = (mi.kode ?? '').trim().toUpperCase();
      if (direct) return direct;
      const masterKode = mi.test_id ? (masterById.get(mi.test_id)?.kode ?? '').trim().toUpperCase() : '';
      if (masterKode) return masterKode;
      const inferredLis = mapMcuItemToLisCode(mi);
      if (inferredLis) {
        const mappedList = CODE_TO_MCUHAJI_KODES[inferredLis.toUpperCase()];
        if (mappedList && mappedList.length > 0) return mappedList[0].toUpperCase();
      }
      return '';
    };

    for (const item of msg.items) {
      if (item.valueType === 'graphic' || item.valueType === 'flag') continue;

      const { mappedKodes, fallbackNames } = getCandidateMcuKodes(item, glucosePhase);
      let matchedItem: McuHajiPemeriksaanItem | undefined;
      let matchedMaster: McuHajiMasterTest | undefined;
      let matchedKode = '';

      // 1. Match by effective MCU kode (explicit MCUPemeriksaanItem.kode, MasterTest.kode via test_id, or inferred from nama when kode is blank).
      //    When multiple codes apply (e.g. KIM-001 GDP vs KIM-002 G2PP without an explicit phase tag), prefer an item that is still pending!
      const orderedCodes = [...mappedKodes, ...fallbackNames];
      const matchingItems: Array<{ mi: McuHajiPemeriksaanItem; kode: string }> = [];
      for (const code of orderedCodes) {
        const found = mcuItems.find((mi) => resolveEffectiveMcuKode(mi) === code);
        if (found && !matchingItems.some((x) => x.mi.id === found.id)) {
          matchingItems.push({ mi: found, kode: resolveEffectiveMcuKode(found) || code });
        }
      }
      if (matchingItems.length > 0) {
        const preferredPending =
          !glucosePhase && matchingItems.length > 1
            ? matchingItems.find((x) => ITEM_UPDATABLE_STATUSES.has((x.mi.status ?? '').trim()))
            : undefined;
        const chosen = preferredPending ?? matchingItems[0];
        matchedItem = chosen.mi;
        matchedKode = chosen.kode;
      }

      // 2. Fallback to exact item name ONLY for items whose kode is blank (e.g. TSH)
      if (!matchedItem) {
        for (const code of orderedCodes) {
          const foundByName = mcuItems.find(
            (mi) => !mi.kode?.trim() && mi.nama.trim().toUpperCase() === code
          );
          if (foundByName) {
            matchedItem = foundByName;
            matchedKode = code;
            break;
          }
        }
      }

      if (matchedItem) {
        matchedMaster =
          (matchedItem.test_id ? masterById.get(matchedItem.test_id) : undefined) ??
          masterByKode.get(matchedKode) ??
          masterByName.get(matchedItem.nama.trim().toUpperCase());
      }

      if (!matchedItem) continue;

      // Hematology rule: process only the 5 core parameters in this raw loop.
      // For 5-part Sysmex XN-330, the 6 normalized 100%-total diff count params (HEM-006..HEM-011)
      // are written below; for 3-part Mindray BC-20s/30s, diff count is excluded (manual entry).
      if (isHematology && !HEMATOLOGY_CORE_MCU_KODES.has(matchedKode)) {
        continue;
      }

      // Clean analyzer flag prefixes & skip invalid values ("*****" or "+++++")
      const parsedVal = parseAnalyzerValue(item.value);
      if (parsedVal.invalidMarker) {
        continue;
      }
      const cleanedRawValue = parsedVal.displayText ?? item.value;

      const testId = matchedItem.test_id ?? matchedMaster?.id ?? '';
      const testName = matchedMaster?.name ?? matchedItem.nama;
      const existing =
        (testId ? existingByTestId.get(testId) : undefined) ??
        existingByName.get(testName.trim().toUpperCase());

      // Clinical safety: NEVER overwrite verified or locked results
      if (existing && (existing.is_locked || existing.status === 'Terverifikasi')) {
        skippedLockedCount += 1;
        continue;
      }

      const formattedValue = formatMcuHajiValue(matchedKode, cleanedRawValue);
      const rawNormalRange = matchedMaster?.normal_range || matchedItem.nilai_normal || item.referenceRange || '';
      const normalRange = pickGenderNormalRange(rawNormalRange, gender);
      const unit = matchedMaster?.unit || matchedItem.satuan || item.unit || '';
      const method = matchedMaster?.method || '';
      const category = matchedMaster?.category || matchedItem.kelompok || 'Hematologi';
      const flag = mapToMcuHajiFlag(item.abnormalFlag ?? parsedVal.extractedFlag);

      const noteParts: string[] = [`Alat: ${msg.instrumentName}`];
      if (fuzzyMatchNote) noteParts.push(fuzzyMatchNote);
      if (msg.deviceMetadata.lotNo) noteParts.push(`Lot: ${msg.deviceMetadata.lotNo}`);
      if (msg.comments.length > 0) noteParts.push(msg.comments.join('; '));
      if (hemSummary && hemSummary.notes.length > 0) {
        for (const n of hemSummary.notes) {
          if (!noteParts.includes(n)) noteParts.push(n);
        }
      }

      const payload: Record<string, unknown> = {
        registration_id: pendaftaran.id,
        registration_number: pendaftaran.nomor_registrasi,
        puskesmas,
        sample_id: sample?.id ?? '',
        sample_code: sample?.sample_code ?? '',
        patient_id: pendaftaran.jemaah_id,
        patient_name: patientName,
        test_id: testId,
        test_name: testName,
        category,
        result_value: formattedValue,
        menyusul: false,
        normal_range: normalRange,
        unit,
        method,
        flag,
        status: targetStatus,
        notes: noteParts.join(' | '),
        input_by: cfg.bridgeOperatorEmail ?? 'bridge@labkespurwakarta.com',
        input_date: nowIso,
        is_locked: false,
      };

      if (existing) {
        await fetchJson(buildEntityUrl(baseUrl, 'TestResult', existing.id), {
          method: 'PUT',
          body: payload,
        });
      } else {
        await fetchJson(buildEntityUrl(baseUrl, 'TestResult'), {
          method: 'POST',
          body: payload,
        });
      }

      if (ITEM_UPDATABLE_STATUSES.has(matchedItem.status ?? '')) {
        await fetchJson(buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', matchedItem.id), {
          method: 'PUT',
          body: {
            status: 'Hasil tersedia',
            petugas: cfg.bridgeOperatorEmail ?? 'bridge@labkespurwakarta.com',
            waktu_status: nowIso,
          },
        });
      }

      writtenCount += 1;
    }

    // 5-part analyzers (Sysmex XN-330 & Mindray BC-5150): write all 6 integer diff count parameters normalized to sum === 100%.
    // 3-part analyzers (Mindray BC-30 / BC-20s): write Limfosit (HEM-010 from LYM%) and Neutrofil Segmen (HEM-009 from GRAN%);
    // Basofil, Eosinofil, Neutrofil Batang, and Monosit stay null so they are left blank for manual entry.
    if (isHematology && hemSummary) {
      const isFull5PartDiff = hemSummary.diffValues.basofil !== null && hemSummary.diffValues.monosit !== null;
      for (const dp of HEMATOLOGY_DIFF_PARAMS) {
        const diffVal = hemSummary.diffValues[dp.key];
        if (diffVal === null || diffVal === undefined) continue;

        const matchedItem = mcuItems.find(
          (mi) => mi.kode && mi.kode.trim().toUpperCase() === dp.mcuKode
        );
        if (!matchedItem) continue;

        const matchedMaster =
          (matchedItem.test_id ? masterById.get(matchedItem.test_id) : undefined) ??
          masterByKode.get(dp.mcuKode) ??
          masterByName.get(matchedItem.nama.trim().toUpperCase());

        const testId = matchedItem.test_id ?? matchedMaster?.id ?? '';
        const testName = matchedMaster?.name ?? matchedItem.nama;
        const existing =
          (testId ? existingByTestId.get(testId) : undefined) ??
          existingByName.get(testName.trim().toUpperCase());

        if (existing && (existing.is_locked || existing.status === 'Terverifikasi')) {
          skippedLockedCount += 1;
          continue;
        }

        const flag: McuHajiFlag =
          diffVal < dp.normalMin ? 'L' : diffVal > dp.normalMax ? 'H' : 'Normal';

        const diffTag = isFull5PartDiff ? 'Diff 100%' : 'Diff 3-part';
        const noteParts: string[] = [`Alat: ${msg.instrumentName} (${diffTag})`];
        if (fuzzyMatchNote) noteParts.push(fuzzyMatchNote);
        if (hemSummary.notes.length > 0) {
          for (const n of hemSummary.notes) {
            if (!noteParts.includes(n)) noteParts.push(n);
          }
        }

        const payload: Record<string, unknown> = {
          registration_id: pendaftaran.id,
          registration_number: pendaftaran.nomor_registrasi,
          puskesmas,
          sample_id: sample?.id ?? '',
          sample_code: sample?.sample_code ?? '',
          patient_id: pendaftaran.jemaah_id,
          patient_name: patientName,
          test_id: testId,
          test_name: testName,
          category: matchedMaster?.category || matchedItem.kelompok || 'Hematologi',
          result_value: String(diffVal),
          menyusul: false,
          normal_range: pickGenderNormalRange(matchedMaster?.normal_range || matchedItem.nilai_normal || '', gender),
          unit: matchedMaster?.unit || matchedItem.satuan || '%',
          method: matchedMaster?.method || '',
          flag,
          status: targetStatus,
          notes: noteParts.join(' | '),
          input_by: cfg.bridgeOperatorEmail ?? 'bridge@labkespurwakarta.com',
          input_date: nowIso,
          is_locked: false,
        };

        if (existing) {
          await fetchJson(buildEntityUrl(baseUrl, 'TestResult', existing.id), {
            method: 'PUT',
            body: payload,
          });
        } else {
          await fetchJson(buildEntityUrl(baseUrl, 'TestResult'), {
            method: 'POST',
            body: payload,
          });
        }

        if (ITEM_UPDATABLE_STATUSES.has(matchedItem.status ?? '')) {
          await fetchJson(buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', matchedItem.id), {
            method: 'PUT',
            body: {
              status: 'Hasil tersedia',
              petugas: cfg.bridgeOperatorEmail ?? 'bridge@labkespurwakarta.com',
              waktu_status: nowIso,
            },
          });
        }

        writtenCount += 1;
      }
    }

    if (writtenCount === 0 && skippedLockedCount === 0) {
      throw new Error(
        `Pendaftaran '${pendaftaran.nomor_registrasi}' ditemukan, tetapi tidak ada kode tes yang cocok dengan MCUPemeriksaanItem di MCU Haji`
      );
    }

    return {
      writtenCount,
      skippedLockedCount,
      nomorRegistrasi: pendaftaran.nomor_registrasi,
    };
  }

  /**
   * Looks up pending test orders from MCU Haji Base44 for bidirectional analyzer Host Query
   * (e.g., Mindray BS-240 barcode scanner QRY^Q02 -> DSR^Q03).
   */
  async lookupOrderForSample(
    cfg: LisConfig,
    sampleId: string,
    fetchJson: McuHajiFetchFn
  ): Promise<McuHajiOrderLookupResult | null> {
    const baseUrl = cfg.base44ApiBaseUrl;
    if (!baseUrl) return null;

    const cleanId = sampleId.trim();
    if (!cleanId) return null;

    // Strict barcode/registration match only (no risky fuzzy matching during automated worklist download)
    const resolved = await this.resolveRegistration(baseUrl, cleanId, undefined, fetchJson, false);
    if (!resolved) return null;

    const { pendaftaran, jemaah, sample } = resolved;
    const itemsRes = await fetchJson(
      buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', undefined, { pendaftaran_id: pendaftaran.id }, 200),
      { method: 'GET' }
    );
    const mcuItems = extractList<McuHajiPemeriksaanItem>(itemsRes.json);
    const pendingItems = mcuItems.filter((mi) => ITEM_UPDATABLE_STATUSES.has((mi.status ?? '').trim()));
    const compactBarcodeInfo = parseCompactMcuHajiBarcode(cleanId);
    const is2ppTube = compactBarcodeInfo?.glucosePhase === 'G2PP';

    const lisTestCodes: string[] = [];
    const seen = new Set<string>();
    for (const mi of pendingItems) {
      const lisCode = mapMcuItemToLisCode(mi);
      if (is2ppTube && lisCode !== 'G2PP') continue;
      if (lisCode && !seen.has(lisCode)) {
        seen.add(lisCode);
        lisTestCodes.push(lisCode);
      }
    }

    const fullName = (jemaah?.nama_jemaah ?? sample?.patient_name ?? '').trim();
    const nameParts = fullName ? fullName.split(/\s+/) : [];
    const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : nameParts[0] ?? '';
    const firstName = nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : '';
    const genderRaw = jemaah?.jenis_kelamin ?? sample?.jenis_kelamin;

    return {
      sampleId: cleanId,
      patientId: pendaftaran.nomor_registrasi || pendaftaran.jemaah_id,
      patientFirstName: firstName,
      patientLastName: lastName,
      patientDob: jemaah?.tanggal_lahir ? jemaah.tanggal_lahir.replace(/\D/g, '').slice(0, 8) : undefined,
      patientGender: genderRaw === 'L' ? 'M' : genderRaw === 'P' ? 'F' : 'U',
      sampleType: mapMcuSampleTypeCode(sample?.sample_type, cleanId),
      priority: 'R',
      lisTestCodes,
    };
  }

  /**
   * Lists pending orders from MCU Haji Base44 within a registration date range (YYYY-MM-DD),
   * used for Mindray BS-240 group download (`QRY^Q02` by test time).
   */
  async lookupPendingOrdersInRange(
    cfg: LisConfig,
    startDateIso: string,
    endDateIso: string,
    fetchJson: McuHajiFetchFn
  ): Promise<McuHajiOrderLookupResult[]> {
    const baseUrl = cfg.base44ApiBaseUrl;
    if (!baseUrl) return [];

    const query = startDateIso === endDateIso ? { tanggal_registrasi: startDateIso } : {};
    const [pRes, allJemaah] = await Promise.all([
      fetchJson(buildEntityUrl(baseUrl, 'PendaftaranMCU', undefined, query, 100), { method: 'GET' }),
      this.getAllJemaah(baseUrl, fetchJson),
    ]);

    const pends = extractList<McuHajiPendaftaran>(pRes.json).filter((p) => {
      const st = (p.status ?? '').trim().toLowerCase();
      if (st === 'selesai' || st === 'batal') return false;
      const dt = (p.tanggal_registrasi ?? '').slice(0, 10);
      if (dt && (dt < startDateIso || dt > endDateIso)) return false;
      return Boolean(p.nomor_registrasi);
    });

    const jemaahById = new Map(allJemaah.map((j) => [j.id, j]));
    const results: McuHajiOrderLookupResult[] = [];

    // Fetch MCUPemeriksaanItem in bounded concurrent batches of 5 for fast response (< 2s)
    for (let i = 0; i < pends.length; i += 5) {
      const batch = pends.slice(i, i + 5);
      const batchItems = await Promise.all(
        batch.map(async (pendaftaran) => {
          try {
            const itemsRes = await fetchJson(
              buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', undefined, { pendaftaran_id: pendaftaran.id }, 200),
              { method: 'GET' }
            );
            const mcuItems = extractList<McuHajiPemeriksaanItem>(itemsRes.json);
            const pendingItems = mcuItems.filter((mi) => ITEM_UPDATABLE_STATUSES.has((mi.status ?? '').trim()));
            const lisTestCodes: string[] = [];
            const seen = new Set<string>();
            for (const mi of pendingItems) {
              const lisCode = mapMcuItemToLisCode(mi);
              if (lisCode && !seen.has(lisCode)) {
                seen.add(lisCode);
                lisTestCodes.push(lisCode);
              }
            }
            if (lisTestCodes.length === 0) return null;

            const jemaah = pendaftaran.jemaah_id ? jemaahById.get(pendaftaran.jemaah_id) : undefined;
            const fullName = (jemaah?.nama_jemaah ?? '').trim();
            const nameParts = fullName ? fullName.split(/\s+/) : [];
            const lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : nameParts[0] ?? '';
            const firstName = nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : '';
            const genderRaw = jemaah?.jenis_kelamin;

            const pendingChemCodes = lisTestCodes.filter((c) => CHEMISTRY_LIS_CODES.has(c));
            const is2ppOnly = pendingChemCodes.length === 1 && pendingChemCodes[0] === 'G2PP';
            const compactBarcode = formatCompactMcuHajiBarcode(pendaftaran.nomor_registrasi, is2ppOnly);

            return {
              sampleId: compactBarcode,
              patientId: pendaftaran.nomor_registrasi || pendaftaran.jemaah_id,
              patientFirstName: firstName,
              patientLastName: lastName,
              patientDob: jemaah?.tanggal_lahir ? jemaah.tanggal_lahir.replace(/\D/g, '').slice(0, 8) : undefined,
              patientGender: genderRaw === 'L' ? 'M' : genderRaw === 'P' ? 'F' : 'U',
              sampleType: 'S',
              priority: 'R',
              lisTestCodes,
            } satisfies McuHajiOrderLookupResult;
          } catch {
            return null;
          }
        })
      );
      for (const item of batchItems) {
        if (item) results.push(item);
      }
    }

    return results;
  }

  /**
   * Finds active MCU Haji registrations on `dateIso` whose registration tail matches `seqNum`
   * (e.g. seqNum=1 -> `-001` or `-0001`) AND that have at least 1 item in `requiredKodes`.
   * Used for numeric-only analyzers like Mindray UA-600T (Urine) and Caretium XC-A30 (LED).
   */
  async findCandidatesByDailySeqAndKodes(
    cfg: LisConfig,
    seqNum: number,
    dateIso: string,
    requiredKodes: Set<string>,
    fetchJson: McuHajiFetchFn
  ): Promise<Array<{ nomorRegistrasi: string; patientName: string }>> {
    const baseUrl = cfg.base44ApiBaseUrl;
    if (!baseUrl || seqNum <= 0) return [];

    const seq3 = String(seqNum).padStart(3, '0');
    const seq4 = String(seqNum).padStart(4, '0');

    const pRes = await fetchJson(
      buildEntityUrl(baseUrl, 'PendaftaranMCU', undefined, { tanggal_registrasi: dateIso }, 200),
      { method: 'GET' }
    );
    const matchingPends = extractList<McuHajiPendaftaran>(pRes.json).filter((p) => {
      const st = (p.status ?? '').trim().toLowerCase();
      if (st === 'selesai' || st === 'batal') return false;
      const reg = (p.nomor_registrasi ?? '').trim();
      const pid = (p.id_pendaftaran ?? '').trim();
      return (
        reg.endsWith(`-${seq3}`) ||
        reg.endsWith(`-${seq4}`) ||
        pid.endsWith(`-${seq3}`) ||
        pid.endsWith(`-${seq4}`)
      );
    });

    if (matchingPends.length === 0) return [];

    const allJemaah = await this.getAllJemaah(baseUrl, fetchJson);
    const jemaahById = new Map(allJemaah.map((j) => [j.id, j.nama_jemaah]));
    const out: Array<{ nomorRegistrasi: string; patientName: string }> = [];

    for (const p of matchingPends) {
      const itemsRes = await fetchJson(
        buildEntityUrl(baseUrl, 'MCUPemeriksaanItem', undefined, { pendaftaran_id: p.id }, 200),
        { method: 'GET' }
      );
      const items = extractList<McuHajiPemeriksaanItem>(itemsRes.json);
      const hasMatch = items.some((mi) => {
        const k = (mi.kode ?? '').trim().toUpperCase();
        if (requiredKodes.has(k)) return true;
        const inferred = mapMcuItemToLisCode(mi);
        return Boolean(inferred && requiredKodes.has(inferred));
      });
      if (hasMatch) {
        out.push({
          nomorRegistrasi: p.nomor_registrasi,
          patientName: jemaahById.get(p.jemaah_id) || p.nomor_registrasi,
        });
      }
    }

    return out;
  }
}
