import crypto from 'node:crypto';
import type { ParsedHl7Message } from '../engines/hl7-mllp.ts';
import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingEntry,
  TestMappingsConfig,
} from '../types.ts';
import { applyUnitConversion, classifyValueType, resolveTestMapping } from './mapping.ts';

/**
 * SD Biosensor STANDARD F-Line (F200 / F2400) Driver
 * Compliant with: IHE PCD-01 DEC (HL7 v2.6) Communication Guidance 1.3.0
 * Document ID: SDT-FLINE-COMMUNICATION-GUIDANCE-1.0
 *
 * Key protocol rules from the official guidance:
 * 1. Transport: TCP/IP MLLP (<0x0B> ... <0x1C><0x0D>), analyzer calls shutdown(SD_SEND)
 *    right after sending observation and waits until server returns ACK and closes (FIN).
 * 2. Acknowledgement: MSH ... ||ACK^R01^ACK|<UUID>|P|2.6 + MSA|CA|<MSH-10>
 *    (Commit Accept "CA" per HL7 v2.6 Enhanced Mode AL/NE in MSH-15/16).
 * 3. Sample ID: Real F200/F2400 places analyzer-generated GUIDs in OBR-2/OBR-3,
 *    while user-entered Patient/Sample ID is in PID-3. Prefer PID-3 when OBR-3 is a GUID.
 * 4. PID-5: "^^^^^^U" has NameTypeCode "U" in component 7 -> must NOT become patientName="U".
 * 5. Observation values:
 *    - Qualitative (OBX-2 empty / ST): OBX-8 carries 'A' (Positive) or 'N' (Negative).
 *    - CWE (Coded with Exception, e.g. Influenza A/B): OBX-5 is "LA19017-5^Influenza A virus positive^LN".
 *    - Quantitative (OBX-2 = NM): OBX-5 numeric, OBX-6 unit (e.g. "%^Percent^NGSP"), OBX-7 range ("[4.0;15.0]").
 *    - OBX-11: 'F' = Valid, 'X' = Invalid.
 * 6. QC detection: Often omits PID; OBX-3 starts with "QC-" or ends with "-255", or OBX-8 is "QC"/"Pass"/"Fail".
 * 7. NTE metadata: Device Information (Date of manufacture, LotNo, SerialNo, Kind) and Cut Off Index (Value=...).
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isGuidIdentifier(rawField: string, firstComponent: string): boolean {
  if (!firstComponent) return false;
  if (UUID_RE.test(firstComponent)) return true;
  const parts = rawField.split('^');
  return parts.some((p) => p.trim().toUpperCase() === 'GUID');
}

function parseHl7XpnName(rawPid5: string): string | undefined {
  if (!rawPid5) return undefined;
  const parts = rawPid5.split('^');
  // HL7 XPN: 0=Family, 1=Given, 2=Middle, 3=Suffix, 4=Prefix, 5=Degree, 6=NameTypeCode (e.g. 'U')
  const nameParts = parts
    .slice(0, 6)
    .map((p) => p.trim())
    .filter(Boolean);
  return nameParts.length > 0 ? nameParts.join(' ') : undefined;
}

function formatHl7TimestampWithOffset(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const tzMin = -date.getTimezoneOffset();
  const sign = tzMin >= 0 ? '+' : '-';
  const absMin = Math.abs(tzMin);
  const tz = `${sign}${pad(Math.floor(absMin / 60))}${pad(absMin % 60)}`;
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}${tz}`
  );
}

/**
 * Builds IHE PCD-01 / SD Biosensor F-Line compliant ACK^R01^ACK with MSA|CA|<MSH-10>.
 */
export function buildSdBiosensorF200Ack(
  incoming: ParsedHl7Message,
  ackCode: 'CA' | 'CE' | 'CR' = 'CA',
  receivingApp = 'LIS-BRIDGE',
  receivingFacility = 'PATKLIN'
): string {
  const ts = formatHl7TimestampWithOffset();
  const ctrlId = crypto.randomUUID().toUpperCase();
  const msh = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    receivingApp,
    receivingFacility,
    incoming.sendingFacility || incoming.sendingApp || '',
    '',
    ts,
    '',
    'ACK^R01^ACK',
    ctrlId,
    incoming.processingId || 'P',
    incoming.version || '2.6',
  ].join('|');

  const msa = ['MSA', ackCode, incoming.messageControlId].join('|');
  return `${msh}\r${msa}\r`;
}

function resolveFLineMapping(
  mappings: TestMappingsConfig,
  code: string,
  displayName?: string
): ReturnType<typeof resolveTestMapping> {
  const direct = resolveTestMapping(mappings, 'sdbiosensor-f200', code);
  if (!direct.unmapped) return direct;

  const table = mappings['sdbiosensor-f200'] ?? {};
  const codeUpper = code.trim().toUpperCase();
  const nameUpper = (displayName ?? '').trim().toUpperCase();

  // Match by LOINC code (e.g. 55454-3 or 4548-4 -> HBA1C, 14957-5 -> MALB) or display name
  for (const [, entry] of Object.entries(table)) {
    const e = entry as TestMappingEntry;
    if (e.loinc && e.loinc.trim().toUpperCase() === codeUpper) {
      return {
        lisCode: e.lisCode,
        lisCodeAliases: e.lisCodeAliases,
        name: e.name,
        loinc: e.loinc,
        unmapped: false,
        entry: e,
      };
    }
    if (nameUpper && e.name.trim().toUpperCase() === nameUpper) {
      return {
        lisCode: e.lisCode,
        lisCodeAliases: e.lisCodeAliases,
        name: e.name,
        loinc: e.loinc,
        unmapped: false,
        entry: e,
      };
    }
  }

  // Fallback to display name key if present
  if (displayName) {
    const byName = resolveTestMapping(mappings, 'sdbiosensor-f200', displayName);
    if (!byName.unmapped) return byName;
  }

  return direct;
}

export function parseSdBiosensorF200Message(
  hl7: ParsedHl7Message,
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): NormalizedLabMessage | null {
  let sampleId = 'UNKNOWN';
  let obrSampleId: string | undefined;
  let obrIsGuid = false;
  let patientId: string | undefined;
  let patientName: string | undefined;
  let patientDob: string | undefined;
  let patientGender: string | undefined;
  let hasPidSegment = false;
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
      hasPidSegment = true;
      const pid3 = (seg.fields[3] ?? '').split('^')[0]?.trim();
      if (pid3) patientId = pid3;
      const parsedName = parseHl7XpnName(seg.fields[5] ?? '');
      if (parsedName) patientName = parsedName;
      if (seg.fields[7]?.trim()) patientDob = seg.fields[7].trim();
      if (seg.fields[8]?.trim()) patientGender = seg.fields[8].trim();
    } else if (seg.name === 'OBR') {
      const rawObrId = (seg.fields[3] || seg.fields[2] || '').trim();
      const firstPart = rawObrId.split('^')[0]?.trim() || '';
      if (firstPart) {
        obrSampleId = firstPart;
        obrIsGuid = isGuidIdentifier(rawObrId, firstPart);
        if (obrIsGuid) {
          deviceMetadata.orderGuid = firstPart;
        }
      }
      const serviceId = (seg.fields[4] ?? '').trim();
      const serviceUpper = serviceId.toUpperCase();
      const serviceCode = serviceId.split('^')[0]?.trim() ?? '';
      if (
        serviceUpper.includes('QC') ||
        serviceCode.endsWith('-255') ||
        firstPart.toUpperCase().startsWith('QC')
      ) {
        isQc = true;
      }
    } else if (seg.name === 'OBX') {
      const valType = (seg.fields[2] ?? '').trim().toUpperCase();
      const obx3Raw = (seg.fields[3] ?? '').trim();
      const obx3Parts = obx3Raw.split('^');
      const rawCode = (obx3Parts[0] || obx3Parts[1] || '').trim();
      const displayName = obx3Parts[1]?.trim() || undefined;
      if (!rawCode) continue;

      const rawObx5 = (seg.fields[5] ?? '').trim();
      const unit = (seg.fields[6] ?? '').split('^')[0]?.trim() || undefined;
      const referenceRange = (seg.fields[7] ?? '').trim() || undefined;
      const rawAbnormalFlag = (seg.fields[8] ?? '').trim();
      const resultStatus = (seg.fields[11] ?? '').trim().toUpperCase() || undefined;
      const completedAt = (seg.fields[19] || seg.fields[14] || '').trim() || undefined;
      const operatorId = (seg.fields[16] ?? '').split('^')[0]?.trim() || undefined;

      // Detect F-Line QC observations (OBX-3 = QC-n^...^SDB or *-255, or OBX-8 = QC/Pass/Fail)
      const rawCodeUpper = rawCode.toUpperCase();
      const flagUpper = rawAbnormalFlag.toUpperCase();
      if (
        rawCodeUpper.startsWith('QC-') ||
        rawCodeUpper.endsWith('-255') ||
        flagUpper === 'QC' ||
        flagUpper === 'PASS' ||
        flagUpper === 'FAIL' ||
        (!hasPidSegment && (displayName ?? '').toUpperCase().includes('CONTROL'))
      ) {
        isQc = true;
      }

      // Resolve value per PCD-01 rules:
      // - OBX-11 = 'X' -> Invalid observation
      // - OBX-2 = 'CWE' -> OBX-5 is "Code^Text^LN" (e.g. "LA19017-5^Influenza A virus positive^LN")
      // - Qualitative with empty OBX-5 -> OBX-8 'A' = Positive, 'N' = Negative
      let value = rawObx5;
      let abnormalFlag: string | undefined = rawAbnormalFlag || undefined;

      if (valType === 'CWE' && rawObx5.includes('^')) {
        const cweParts = rawObx5.split('^');
        value = (cweParts[1] || cweParts[0] || '').trim();
        if (!abnormalFlag) {
          if (/positive|detected|reactive/i.test(value)) abnormalFlag = 'A';
          else if (/negative|not\s+detected|non-?reactive/i.test(value)) abnormalFlag = 'N';
        }
      } else if (!value) {
        if (resultStatus === 'X') {
          value = 'Invalid';
        } else if (flagUpper === 'A') {
          value = 'Positive';
        } else if (flagUpper === 'N') {
          value = 'Negative';
        }
      }

      if (resultStatus === 'X' && value && !/invalid/i.test(value)) {
        value = `${value} (Invalid)`;
      }

      const mapped = resolveFLineMapping(mappings, rawCode, displayName);
      const converted = applyUnitConversion(value, unit, mapped.entry);
      const itemName = mapped.unmapped && displayName ? displayName : mapped.name;

      items.push({
        rawCode,
        lisCode: mapped.lisCode,
        lisCodeAliases: mapped.lisCodeAliases,
        name: itemName,
        loinc: mapped.loinc || (/^\d{3,6}-\d$/.test(rawCode) ? rawCode : undefined),
        value: converted.value,
        unit: converted.unit,
        referenceRange,
        abnormalFlag,
        resultStatus,
        completedAt,
        operatorId,
        valueType: valType === 'NM' ? 'numeric' : classifyValueType(rawCode, converted.value),
        unmapped: mapped.unmapped,
      });
    } else if (seg.name === 'NTE') {
      const note = (seg.fields[3] ?? '').trim();
      if (!note) continue;
      comments.push(note);

      // Extract SD Biosensor F-line metadata (Device Information & Cut Off Index)
      const serialMatch = note.match(/SerialNo[:=\s]+([^,\s;]+)/i);
      if (serialMatch) deviceMetadata.serialNo = serialMatch[1];
      const lotMatch = note.match(/LotNo[:=\s]+([^,\s;]+)/i);
      if (lotMatch) deviceMetadata.lotNo = lotMatch[1];
      const kindMatch = note.match(/Kind[:=\s]+([^,\s;]+)/i);
      if (kindMatch) deviceMetadata.kind = kindMatch[1];
      const mfgMatch = note.match(/Date of manufacture[:=\s]+([^,\s;]+)/i);
      if (mfgMatch) deviceMetadata.manufactureDate = mfgMatch[1];
      const coiMatch = note.match(/Cut Off Index,\s*Value[:=\s]+([^,\s;]+)/i);
      if (coiMatch) {
        deviceMetadata.cutOffIndex = deviceMetadata.cutOffIndex
          ? `${deviceMetadata.cutOffIndex}, ${coiMatch[1]}`
          : coiMatch[1];
      }
    }
  }

  // Prefer PID-3 when OBR-3 is an analyzer-generated GUID (real F200/F2400 behavior)
  if (obrIsGuid && patientId) {
    sampleId = patientId;
  } else if (obrSampleId) {
    sampleId = obrSampleId;
  } else if (patientId) {
    sampleId = patientId;
  }

  if (isQc && obrIsGuid && !patientId) {
    sampleId = `QC-${items[0]?.rawCode || 'FLINE'}`;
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
