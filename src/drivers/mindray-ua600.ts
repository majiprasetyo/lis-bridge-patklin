import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { classifyValueType, resolveTestMapping } from './mapping.ts';

const KNOWN_URINE_CODES = new Set([
  'UBG',
  'BIL',
  'KET',
  'BLD',
  'PRO',
  'NIT',
  'LEU',
  'GLU',
  'SG',
  'PH',
  'VC',
  'ASC',
  'CRE',
  'CA',
  'MA',
]);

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
  let completedAt: string | undefined;
  let isQc = false;
  const items: NormalizedResultItem[] = [];
  const comments: string[] = [];
  const deviceMetadata: Record<string, string> = {};

  for (const line of lines) {
    // Capture Sample ID / NO. / ID:
    const sidMatch = line.match(/^(?:NO\.?|Sample\s*ID|ID|Barcode)\s*[:=#]?\s*([A-Za-z0-9_-]+)/i);
    if (sidMatch) {
      sampleId = sidMatch[1].trim();
      continue;
    }

    // Capture Date/Time line (e.g. "Date: 2026-12-01 08:30:12" or "2026-12-01 08:30")
    const dtMatch = line.match(/(?:Date\s*[:=]?\s*)?(\d{4}[-/]\d{2}[-/]\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)/i);
    if (dtMatch && !completedAt) {
      completedAt = dtMatch[1].trim();
      continue;
    }

    if (/\bQC\b|CONTROL/i.test(line)) {
      isQc = true;
      comments.push(line);
      continue;
    }

    // Capture urine chemistry parameter row, e.g.:
    // "*PRO   +2   100 mg/dL"
    // "GLU    Neg"
    // "SG     1.020"
    // "pH     6.5"
    // "UBG:   Normal  3.2 umol/L"
    const paramMatch = line.match(/^(\*)?\s*([A-Za-z]{2,4})\s*[:=]?\s+(.+)$/);
    if (!paramMatch) continue;

    const abnormalStar = Boolean(paramMatch[1]);
    const rawCodeUpper = paramMatch[2].toUpperCase();
    if (!KNOWN_URINE_CODES.has(rawCodeUpper)) continue;

    const canonicalCode = rawCodeUpper === 'ASC' ? 'VC' : rawCodeUpper;
    const rest = paramMatch[3].trim();

    // Split value and optional trailing unit (e.g. "100 mg/dL", "3.2 umol/L", "+2 100 mg/dL")
    const unitMatch = rest.match(/^(.*?)\s+(mg\/dL|g\/L|mmol\/L|umol\/L|Cell\/uL|Leu\/uL|Ery\/uL)$/i);
    const value = (unitMatch ? unitMatch[1] : rest).replace(/\s+/g, ' ').trim();
    const unit = unitMatch ? unitMatch[2] : undefined;

    const mapped = resolveTestMapping(mappings, 'mindray-ua600', canonicalCode);
    items.push({
      rawCode: canonicalCode,
      lisCode: mapped.lisCode,
      lisCodeAliases: mapped.lisCodeAliases,
      name: mapped.name,
      loinc: mapped.loinc,
      value,
      unit,
      abnormalFlag: abnormalStar ? 'A' : undefined,
      resultStatus: 'F',
      completedAt,
      valueType: classifyValueType(canonicalCode, value),
      unmapped: mapped.unmapped,
    });
  }

  if (items.length === 0) {
    return null;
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
