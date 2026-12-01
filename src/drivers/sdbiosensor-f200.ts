import type { ParsedHl7Message } from '../engines/hl7-mllp.ts';
import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { applyUnitConversion, classifyValueType, resolveTestMapping } from './mapping.ts';

export function parseSdBiosensorF200Message(
  hl7: ParsedHl7Message,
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
  const deviceMetadata: Record<string, string> = {
    sendingApp: hl7.sendingApp,
    sendingFacility: hl7.sendingFacility,
    hl7Version: hl7.version,
    messageControlId: hl7.messageControlId,
  };

  for (const seg of hl7.segments) {
    if (seg.name === 'PID') {
      const pid3 = (seg.fields[3] ?? '').split('^')[0]?.trim();
      if (pid3) patientId = pid3;
      const pid5 = (seg.fields[5] ?? '').replace(/\^+/g, ' ').trim();
      if (pid5) patientName = pid5;
      if (seg.fields[7]?.trim()) patientDob = seg.fields[7].trim();
      if (seg.fields[8]?.trim()) patientGender = seg.fields[8].trim();
    } else if (seg.name === 'OBR') {
      const sid = (seg.fields[3] || seg.fields[2] || '').split('^')[0]?.trim();
      if (sid) sampleId = sid;
      const serviceId = (seg.fields[4] ?? '').toUpperCase();
      if (serviceId.includes('QC') || sampleId.toUpperCase().startsWith('QC')) {
        isQc = true;
      }
    } else if (seg.name === 'OBX') {
      const obx3Parts = (seg.fields[3] ?? '').split('^');
      const rawCode = (obx3Parts[0] || obx3Parts[1] || '').trim();
      const value = (seg.fields[5] ?? '').trim();
      if (!rawCode) continue;

      const unit = (seg.fields[6] ?? '').split('^')[0]?.trim() || undefined;
      const referenceRange = (seg.fields[7] ?? '').trim() || undefined;
      const abnormalFlag = (seg.fields[8] ?? '').trim() || undefined;
      const resultStatus = (seg.fields[11] ?? '').trim() || undefined;
      const completedAt = (seg.fields[14] ?? '').trim() || undefined;

      const mapped = resolveTestMapping(mappings, 'sdbiosensor-f200', rawCode);
      const converted = applyUnitConversion(value, unit, mapped.entry);
      items.push({
        rawCode,
        lisCode: mapped.lisCode,
        lisCodeAliases: mapped.lisCodeAliases,
        name: mapped.unmapped && obx3Parts[1]?.trim() ? obx3Parts[1].trim() : mapped.name,
        loinc: mapped.loinc,
        value: converted.value,
        unit: converted.unit,
        referenceRange,
        abnormalFlag,
        resultStatus,
        completedAt,
        valueType: classifyValueType(rawCode, value),
        unmapped: mapped.unmapped,
      });
    } else if (seg.name === 'NTE') {
      const note = (seg.fields[3] ?? '').trim();
      if (!note) continue;
      comments.push(note);

      // Extract common SD Biosensor F-line metadata (SerialNo, LotNo)
      const serialMatch = note.match(/SerialNo[:=\s]+([^\s,;]+)/i);
      if (serialMatch) deviceMetadata.serialNo = serialMatch[1];
      const lotMatch = note.match(/LotNo[:=\s]+([^\s,;]+)/i);
      if (lotMatch) deviceMetadata.lotNo = lotMatch[1];
    }
  }

  if (sampleId === 'UNKNOWN' && patientId) {
    sampleId = patientId;
  }

  if (items.length === 0) {
    return null;
  }

  return {
    instrumentId: instrument.id,
    instrumentName: instrument.name,
    driver: 'sdbiosensor-f200',
    protocol: 'HL7-MLLP',
    receivedAt: new Date().toISOString(),
    sampleId,
    patientId,
    patientName,
    patientDob,
    patientGender,
    sampleType: 'SERUM/WB',
    isQc,
    items,
    comments,
    deviceMetadata,
  };
}
