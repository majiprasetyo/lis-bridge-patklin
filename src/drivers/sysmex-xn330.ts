import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { applyUnitConversion, classifyValueType, resolveTestMapping } from './mapping.ts';
import { classifySampleForHematology } from '../lis/hematology-rules.ts';

function extractSysmexSampleId(orderFields: string[]): string {
  // Sysmex XN-L O.3 or O.4 can look like "^^SAMPLE001^M" or "SAMPLE001"
  const raw = (orderFields[3] || orderFields[2] || '').trim();
  if (!raw) return 'UNKNOWN';
  if (raw.includes('^')) {
    const parts = raw.split('^').map((p) => p.trim());
    // Component index 2 is typically Sample ID in Sysmex XN-L ("rack^pos^sampleId^attr")
    return parts[2] || parts.find((p) => p.length > 0) || 'UNKNOWN';
  }
  return raw;
}

function extractSysmexTestCode(universalTestId: string): string {
  const parts = universalTestId.split('^');
  // Sysmex XN-L format: ^^^^WBC^1 -> index 4
  if (parts.length >= 5 && parts[4]?.trim()) {
    return parts[4].trim();
  }
  if (parts.length >= 4 && parts[3]?.trim()) {
    return parts[3].trim();
  }
  return universalTestId.trim();
}

export function parseSysmexXn330Message(
  records: string[],
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): NormalizedLabMessage | null {
  let sampleId = 'UNKNOWN';
  let patientId: string | undefined;
  let patientName: string | undefined;
  let patientDob: string | undefined;
  let patientGender: string | undefined;
  let isQc = false;
  const items: NormalizedResultItem[] = [];
  const comments: string[] = [];
  const deviceMetadata: Record<string, string> = {};

  for (const line of records) {
    const fields = line.split('|');
    const type = fields[0]?.trim().toUpperCase();

    if (type === 'H') {
      if (fields[4]) deviceMetadata.sender = fields[4].trim();
      if (fields[12]) deviceMetadata.version = fields[12].trim();
    } else if (type === 'P') {
      if (fields[3]?.trim()) patientId = fields[3].trim();
      if (fields[5]?.trim()) patientName = fields[5].replace(/\^+/g, ' ').trim();
      if (fields[7]?.trim()) patientDob = fields[7].trim();
      if (fields[8]?.trim()) patientGender = fields[8].trim();
    } else if (type === 'O') {
      sampleId = extractSysmexSampleId(fields);
      const actionCode = (fields[11] || '').trim().toUpperCase();
      if (actionCode === 'Q' || sampleId.toUpperCase().startsWith('QC-')) {
        isQc = true;
      }
    } else if (type === 'R') {
      const rawCode = extractSysmexTestCode(fields[2] ?? '');
      const value = (fields[3] ?? '').trim();
      if (!rawCode) continue;

      const valueType = classifyValueType(rawCode, value);
      const mapped = resolveTestMapping(mappings, 'sysmex-xn330', rawCode);
      const rawUnit = fields[4]?.trim() || undefined;
      const converted = applyUnitConversion(value, rawUnit, mapped.entry);
      items.push({
        rawCode,
        lisCode: mapped.lisCode,
        lisCodeAliases: mapped.lisCodeAliases,
        name: mapped.name,
        loinc: mapped.loinc,
        value: converted.value,
        unit: converted.unit,
        referenceRange: fields[5]?.trim() || undefined,
        abnormalFlag: fields[6]?.trim() || undefined,
        resultStatus: fields[8]?.trim() || undefined,
        completedAt: fields[12]?.trim() || undefined,
        valueType,
        unmapped: mapped.unmapped,
      });
    } else if (type === 'C') {
      const text = (fields[3] ?? '').trim();
      if (text) comments.push(text);
    }
  }

  if (items.length === 0 && comments.length === 0) {
    return null;
  }

  const classification = classifySampleForHematology(sampleId, patientName, isQc);
  if (classification.skip) {
    isQc = true;
  } else if (classification.suspiciousQc && !comments.includes('dicurigai QC, cek manual')) {
    comments.push('dicurigai QC, cek manual');
  }

  return {
    instrumentId: instrument.id,
    instrumentName: instrument.name,
    driver: 'sysmex-xn330',
    protocol: 'ASTM',
    receivedAt: new Date().toISOString(),
    sampleId,
    patientId,
    patientName,
    patientDob,
    patientGender,
    sampleType: 'WB',
    isQc,
    items,
    comments,
    deviceMetadata,
  };
}
