import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { classifyValueType, resolveTestMapping } from './mapping.ts';

const CODE_ALIASES: Record<string, string> = {
  UBG: 'UBG',
  URO: 'UBG',
  UROBILINOGEN: 'UBG',
  BIL: 'BIL',
  BILIRUBIN: 'BIL',
  KET: 'KET',
  KETONE: 'KET',
  BLD: 'BLD',
  BLO: 'BLD',
  BLOOD: 'BLD',
  ERY: 'BLD',
  PRO: 'PRO',
  PROTEIN: 'PRO',
  NIT: 'NIT',
  NITRITE: 'NIT',
  LEU: 'LEU',
  LEUKOCYTES: 'LEU',
  WBC: 'LEU',
  GLU: 'GLU',
  GLUCOSE: 'GLU',
  SG: 'SG',
  PH: 'PH',
  VC: 'VC',
  ASC: 'VC',
  CRE: 'CRE',
  CA: 'CA',
  MA: 'MA',
};

function resolveCanonicalUrineCode(rawName: string): string | null {
  const cleaned = rawName.replace(/^\*+/, '').replace(/[:=\s]+$/g, '').trim().toUpperCase();
  return CODE_ALIASES[cleaned] ?? null;
}

/** MCU Haji memetakan kode urin berawalan U- (U-LEU, U-GLU, …).
 *  Kode mentah alat ("LEU", "GLU") bertabrakan dengan kode darah/kimia. */
function withUrinePrefix(code: string): string {
  const c = code.trim().toUpperCase();
  return c.startsWith('U-') ? c : `U-${c}`;
}

/**
 * Parses Mindray UA-600 / UA-600T ASCII frames.
 * Supports:
 * 1) Official Chapter 9 Table 9.2 TAB-delimited format (8-O-1 Odd parity, CRLF lines, 0x09 TAB):
 *    Line 1: 20XX-XX-XX (Date)
 *    Line 2: XX:XX:XX (Time)
 *    Line 3: XXX (Sample ID)
 *    Line 4: Blank line
 *    Line 5..15: <Test Name>\t<Result> (with "+-" for "±" and "u" for "µ")
 * 2) Legacy space-delimited print-block format (Date: ..., NO. ..., *PRO +2 100 mg/dL).
 */
export function parseMindrayUa600Block(
  rawText: string,
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): NormalizedLabMessage | null {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let sampleId = 'UNKNOWN';
  let datePart: string | undefined;
  let timePart: string | undefined;
  let isQc = false;
  const items: NormalizedResultItem[] = [];
  const comments: string[] = [];
  const deviceMetadata: Record<string, string> = {};

  for (const line of lines) {
    // 1. Check TAB-separated parameter line first (Official Table 9.2: Field1<0x09>Field2)
    if (line.includes('\t')) {
      const cols = line
        .split('\t')
        .map((c) => c.trim())
        .filter((c) => c.length > 0);
      if (cols.length >= 2) {
        const rawLeft = cols[0];
        const rawRight = cols.slice(1).join(' ');
        const canonicalCode = resolveCanonicalUrineCode(rawLeft);
        if (canonicalCode) {
          const abnormalStar = rawLeft.startsWith('*') || rawRight.startsWith('*');
          const rest = rawRight.replace(/^\*+/, '').trim();
          const unitMatch = rest.match(/^(.*?)\s+(mg\/dL|g\/L|mmol\/L|umol\/L|Cell\/uL|Leu\/uL|Ery\/uL|\/uL)$/i);
          const value = (unitMatch ? unitMatch[1] : rest).replace(/\s+/g, ' ').trim();
          const unit = unitMatch ? unitMatch[2] : undefined;

          const mapped = resolveTestMapping(mappings, 'mindray-ua600', canonicalCode);
          items.push({
            rawCode: withUrinePrefix(canonicalCode),
            lisCode: withUrinePrefix(mapped.lisCode || canonicalCode),
            lisCodeAliases: (mapped.lisCodeAliases ?? []).map(withUrinePrefix),
            name: mapped.name,
            loinc: mapped.loinc,
            value,
            unit,
            abnormalFlag: abnormalStar ? 'A' : undefined,
            resultStatus: 'F',
            valueType: classifyValueType(canonicalCode, value),
            unmapped: mapped.unmapped,
          });
          continue;
        }
      }
    }

    // 2. Capture explicit Sample ID / NO. / ID / Barcode label
    const sidMatch = line.match(/^(?:NO\.?|Sample\s*ID|ID|Barcode)\s*[,:=#]?\s*([A-Za-z0-9_.-]+)/i);
    if (sidMatch) {
      sampleId = sidMatch[1].trim();
      if (/^QC/i.test(sampleId)) isQc = true;
      continue;
    }

    // 3. Capture Date line (Table 9.2 Line 1: "2026-12-02" or "Date, 2026-12-02" or "Date: 2026-12-01 09:50:10")
    const dtMatch = line.match(
      /^(?:Date\s*[,:=]?\s*)?(\d{4}[-/]\d{2}[-/]\d{2})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?$/i
    );
    if (dtMatch) {
      if (!datePart) datePart = dtMatch[1].trim();
      if (dtMatch[2] && !timePart) timePart = dtMatch[2].trim();
      continue;
    }

    // 4. Capture Time line (Table 9.2 Line 2: "09:50:10" or "Time, 09:50:10")
    const timeMatch = line.match(/^(?:Time\s*[,:=]?\s*)?(\d{2}:\d{2}(?::\d{2})?)$/i);
    if (timeMatch && !timePart) {
      timePart = timeMatch[1].trim();
      continue;
    }

    // 5. QC marker line
    if (/\bQC\b|CONTROL/i.test(line) && items.length === 0) {
      isQc = true;
      comments.push(line);
      continue;
    }

    // 6. Space-separated urine chemistry parameter row (legacy/print-block format)
    const paramMatch = line.match(/^(\*)?\s*([A-Za-z]{2,12})\s*[:=]?\s+(.+)$/);
    if (paramMatch) {
      const canonicalCode = resolveCanonicalUrineCode(paramMatch[2]);
      if (canonicalCode) {
        const abnormalStar = Boolean(paramMatch[1]) || paramMatch[3].trim().startsWith('*');
        const rest = paramMatch[3].replace(/^\*+/, '').trim();
        const unitMatch = rest.match(/^(.*?)\s+(mg\/dL|g\/L|mmol\/L|umol\/L|Cell\/uL|Leu\/uL|Ery\/uL|\/uL)$/i);
        const value = (unitMatch ? unitMatch[1] : rest).replace(/\s+/g, ' ').trim();
        const unit = unitMatch ? unitMatch[2] : undefined;

        const mapped = resolveTestMapping(mappings, 'mindray-ua600', canonicalCode);
        items.push({
          rawCode: withUrinePrefix(canonicalCode),
          lisCode: withUrinePrefix(mapped.lisCode || canonicalCode),
          lisCodeAliases: (mapped.lisCodeAliases ?? []).map(withUrinePrefix),
          name: mapped.name,
          loinc: mapped.loinc,
          value,
          unit,
          abnormalFlag: abnormalStar ? 'A' : undefined,
          resultStatus: 'F',
          valueType: classifyValueType(canonicalCode, value),
          unmapped: mapped.unmapped,
        });
        continue;
      }
    }

    // 7. Table 9.2 Line 3: bare Sample ID (only one field, before any test items, e.g. "001" or "LAB-URN-600")
    if (items.length === 0 && sampleId === 'UNKNOWN' && /^[A-Za-z0-9_.-]{1,32}$/.test(line)) {
      sampleId = line;
      if (/^QC/i.test(sampleId)) isQc = true;
      continue;
    }
  }

  if (items.length === 0) {
    return null;
  }

  const completedAt = [datePart, timePart].filter(Boolean).join(' ') || undefined;
  if (completedAt) {
    deviceMetadata.measuredAt = completedAt;
    for (const item of items) {
      item.completedAt = completedAt;
    }
  }

  return {
    instrumentId: instrument.id,
    instrumentName: instrument.name,
    driver: 'mindray-ua600',
    protocol: 'ASCII-STREAM',
    receivedAt: new Date().toISOString(),
    sampleId,
    sampleType: 'URINE',
    isQc,
    items,
    comments,
    deviceMetadata,
  };
}
