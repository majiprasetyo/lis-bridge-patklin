import type { ParsedHl7Message } from '../engines/hl7-mllp.ts';
import type {
  InstrumentConfig,
  LisOrderInfo,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { applyUnitConversion, classifyValueType, resolveTestMapping } from './mapping.ts';
import { classifySampleForHematology } from '../lis/hematology-rules.ts';

export interface MindrayBc20s30sParseOutcome {
  kind: 'result' | 'query' | 'ignored';
  result?: NormalizedLabMessage;
  querySampleId?: string;
}

const NON_PARAM_METADATA_CODES: Record<string, string> = {
  '08001': 'takeMode',
  '08002': 'bloodMode',
  '08003': 'testMode',
  '01002': 'refGroup',
  '05001': 'qcLevel',
  '01006': 'recheckFlag',
};

const LOINC_TO_PARAM_CODE: Record<string, string> = {
  '6690-2': 'WBC',
  '704-7': 'BAS#',
  '706-2': 'BAS%',
  '751-8': 'NEU#',
  '770-8': 'NEU%',
  '711-2': 'EOS#',
  '713-8': 'EOS%',
  '731-0': 'LYM#',
  '736-9': 'LYM%',
  '742-7': 'MON#',
  '5905-5': 'MON%',
  '789-8': 'RBC',
  '718-7': 'HGB',
  '787-2': 'MCV',
  '785-6': 'MCH',
  '786-4': 'MCHC',
  '788-0': 'RDW-CV',
  '21000-5': 'RDW-SD',
  '4544-3': 'HCT',
  '777-3': 'PLT',
  '32623-1': 'MPV',
  '32207-3': 'PDW',
  '10002': 'PCT',
  '10013': 'PLCC',
  '10014': 'PLCR',
  '10027': 'MID#',
  '10029': 'MID%',
  '10028': 'GRAN#',
  '10030': 'GRAN%',
};

/** Decodes HL7 v2.3.1 escape sequences per Mindray 3107 Protocol Section 3 (single-pass) */
export function decodeHl7Escapes(text: string): string {
  if (!text || !text.includes('\\')) return text;
  return text.replace(/\\(F|S|T|R|E|\.br)\\/gi, (_, token: string) => {
    switch (token.toUpperCase()) {
      case 'F': return '|';
      case 'S': return '^';
      case 'T': return '&';
      case 'R': return '~';
      case 'E': return '\\';
      case '.BR': return '\n';
      default: return `\\${token}\\`;
    }
  });
}

const MORPHOLOGY_FLAG_CODES = new Set<string>([
  '12002',
  '12003',
  '12004',
  '12005',
  '12006',
  '12007',
  '12008',
  '12009',
  '12010',
  '12011',
  '12012',
  '12013',
  '12014',
  '12015',
  '12016',
  '12017',
  '12018',
  '12045',
  '12046',
  '12048',
  '12049',
  '12050',
  '12051',
  '12052',
  '34165-1',
  '15192-8',
  '15198-5',
  '15199-3',
]);

function normalizeGenderFromMindray(raw: string): string | undefined {
  const g = raw.trim().toLowerCase();
  if (!g) return undefined;
  if (g === 'male' || g === 'm') return 'M';
  if (g === 'female' || g === 'f') return 'F';
  return raw.trim();
}

function formatGenderForMindray(gender?: 'M' | 'F' | 'U'): string {
  if (gender === 'M') return 'Male';
  if (gender === 'F') return 'Female';
  return '';
}

function formatHl7Timestamp(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0'),
    String(date.getSeconds()).padStart(2, '0'),
  ].join('');
}

function formatDobForMindray(dob?: string): string {
  if (!dob) return '';
  const digits = dob.replace(/\D/g, '');
  if (digits.length === 8) return `${digits}000000`;
  if (digits.length >= 14) return digits.slice(0, 14);
  return digits;
}

export function parseMindrayBc20s30sMessage(
  hl7: ParsedHl7Message,
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): MindrayBc20s30sParseOutcome {
  const msgType = (hl7.messageType ?? '').trim().toUpperCase();

  // 1. Bidirectional Worklist Query: ORM^O01
  if (msgType.startsWith('ORM')) {
    const orc = hl7.segments.find((s) => s.name === 'ORC');
    const rawSampleId = (orc?.fields[3] || orc?.fields[2] || '').split('^')[0]?.trim() ?? '';
    if (!rawSampleId) {
      return { kind: 'ignored' };
    }
    return { kind: 'query', querySampleId: rawSampleId };
  }

  // 2. Sample or QC Result: ORU^R01
  if (msgType && !msgType.startsWith('ORU')) {
    return { kind: 'ignored' };
  }

  let sampleId = 'UNKNOWN';
  let patientId: string | undefined;
  let patientName: string | undefined;
  let patientDob: string | undefined;
  let patientGender: string | undefined;
  let obrCompletedAt: string | undefined;
  let obrOperatorId: string | undefined;
  let isQc = (hl7.processingId ?? '').trim().toUpperCase() === 'Q';
  let skippedHistograms = 0;

  const items: NormalizedResultItem[] = [];
  const comments: string[] = [];
  const deviceMetadata: Record<string, string> = {
    sendingApp: hl7.sendingApp,
    sendingFacility: hl7.sendingFacility,
    hl7Version: hl7.version,
    processingId: hl7.processingId,
    messageControlId: hl7.messageControlId,
  };

  for (const seg of hl7.segments) {
    if (seg.name === 'PID') {
      const pid3 = (seg.fields[3] ?? '').split('^')[0]?.trim();
      if (pid3) patientId = pid3;

      const nameParts = (seg.fields[5] ?? '')
        .split('^')
        .map((p) => decodeHl7Escapes(p).trim())
        .filter((p) => p.length > 0);
      if (nameParts.length > 0) {
        patientName = nameParts.join(' ');
      }

      const rawDob = (seg.fields[7] ?? '').replace(/\D/g, '');
      if (rawDob.length >= 8) {
        patientDob = rawDob.slice(0, 8);
      }
      const g = normalizeGenderFromMindray(seg.fields[8] ?? '');
      if (g) patientGender = g;
    } else if (seg.name === 'OBR') {
      const obr2 = (seg.fields[2] ?? '').split('^')[0]?.trim();
      const obr3 = (seg.fields[3] ?? '').split('^')[0]?.trim();
      const sid = obr3 || obr2;
      if (sid) sampleId = sid;

      const obr4 = (seg.fields[4] ?? '').trim().toUpperCase();
      if (obr4.startsWith('00003') || obr4.includes('QCR') || sampleId.toUpperCase().startsWith('QC')) {
        isQc = true;
      }
      if (isQc) {
        // Mindray 3107 / BC-30 / BC-5150 QC ORU^R01 carries QC Lot No. in PID-3 (e.g. "B1125H")
        // or OBR-2/OBR-3 (length >= 4), and File No. (e.g. "1") in OBR-3.
        if (patientId && patientId.length >= 3) deviceMetadata.qcLot = patientId;
        else if (obr2 && obr2.length >= 3) deviceMetadata.qcLot = obr2;
        else if (obr3 && obr3.length >= 4) deviceMetadata.qcLot = obr3;
        if (patientDob && !deviceMetadata.qcExpDate) {
          deviceMetadata.qcExpDate = patientDob;
        }
        const obr15 = (seg.fields[15] ?? '').split('^')[0]?.trim();
        if (obr15 && !deviceMetadata.qcLevel) {
          deviceMetadata.qcLevel = obr15;
        }
      }

      const obsTime = (seg.fields[7] ?? '').trim();
      if (obsTime) obrCompletedAt = obsTime;

      const op = (seg.fields[32] ?? '').split('^')[0]?.trim();
      if (op) obrOperatorId = op;
    } else if (seg.name === 'OBX') {
      const obxType = (seg.fields[2] ?? '').trim().toUpperCase();
      const obx3Parts = (seg.fields[3] ?? '').split('^');
      const codeId = (obx3Parts[0] ?? '').trim();
      const rawCodeName = (obx3Parts[1] ?? '').trim();
      const compactCodeName = rawCodeName.replace(/\s+/g, '');
      const value = (seg.fields[5] ?? '').trim();
      const unit = (seg.fields[6] ?? '').split('^')[0]?.trim() || undefined;

      // Skip Base64 binary histograms / scattergrams (OBX-2 = ED)
      if (obxType === 'ED') {
        skippedHistograms += 1;
        continue;
      }

      // Skip histogram discriminator & metadata codes (15000..15999)
      if (/^15\d{3}$/.test(codeId)) {
        continue;
      }

      // Non-parameter metadata OBX rows
      if (codeId in NON_PARAM_METADATA_CODES) {
        if (value) deviceMetadata[NON_PARAM_METADATA_CODES[codeId]] = value;
        continue;
      }
      if (codeId === '30525-0') {
        if (value) deviceMetadata.patientAge = [value, unit].filter(Boolean).join(' ');
        continue;
      }
      if (codeId === '01001') {
        if (value) comments.push(`Remark: ${decodeHl7Escapes(value)}`);
        continue;
      }

      // Morphology / abnormal differential flags (OBX-2 = IS, T/F)
      if (obxType === 'IS' && (MORPHOLOGY_FLAG_CODES.has(codeId) || value === 'T' || value === 'F')) {
        if (value.toUpperCase() === 'T') {
          comments.push(`Flag: ${decodeHl7Escapes(rawCodeName) || codeId}`);
        }
        continue;
      }

      // Per Mindray 3107 Section 4.3.6 (Table 4-7): OBX-3 ID (LOINC/99MRC) is the authoritative identifier
      const primaryCode = LOINC_TO_PARAM_CODE[codeId] || compactCodeName || codeId;
      if (!primaryCode) continue;

      // Resolve mapping: try parameter name first (e.g. WBC, HGB, LYM%, MID%, GRAN%), then LOINC/99MRC ID
      let mapped = resolveTestMapping(mappings, 'mindray-bc20s-30s', primaryCode);
      if (mapped.unmapped && codeId && codeId !== primaryCode) {
        const byId = resolveTestMapping(mappings, 'mindray-bc20s-30s', codeId);
        if (!byId.unmapped) mapped = byId;
      }

      const converted = applyUnitConversion(value, unit, mapped.entry);
      const referenceRange = (seg.fields[7] ?? '').trim() || undefined;
      const abnormalFlag = (seg.fields[8] ?? '').trim() || undefined;
      const resultStatus = (seg.fields[11] ?? '').trim() || undefined;
      const completedAt = (seg.fields[14] ?? '').trim() || obrCompletedAt;
      const accessCheckFlag = (seg.fields[13] ?? '').trim();
      if (accessCheckFlag) {
        comments.push(`${primaryCode} access flag: ${accessCheckFlag}`);
      }

      // For QC ORU^R01 (MSH-11=Q), OBX-7 carries the QC control target range "low-high" (Mean ± 2SD).
      // Scale both bounds with the exact same unit conversion so WBC/PLT/HGB targets match converted values.
      let qcTargetMean: number | undefined;
      let qcTargetSd: number | undefined;
      if (isQc && referenceRange) {
        const rangeMatch = /^(-?\d+(?:[.,]\d+)?)\s*-\s*(-?\d+(?:[.,]\d+)?)$/.exec(referenceRange);
        if (rangeMatch) {
          const lowConv = Number(applyUnitConversion(rangeMatch[1], unit, mapped.entry).value.replace(',', '.'));
          const highConv = Number(applyUnitConversion(rangeMatch[2], unit, mapped.entry).value.replace(',', '.'));
          if (Number.isFinite(lowConv) && Number.isFinite(highConv) && highConv > lowConv) {
            qcTargetMean = Math.round(((lowConv + highConv) / 2) * 10000) / 10000;
            qcTargetSd = Math.round(((highConv - lowConv) / 4) * 10000) / 10000;
          }
        }
      }

      items.push({
        rawCode: primaryCode,
        lisCode: mapped.lisCode,
        lisCodeAliases: mapped.lisCodeAliases,
        name: mapped.unmapped && rawCodeName ? rawCodeName : mapped.name,
        loinc: mapped.loinc ?? (obx3Parts[2]?.trim().toUpperCase() === 'LN' ? codeId : undefined),
        value: converted.value,
        unit: converted.unit,
        referenceRange,
        abnormalFlag,
        resultStatus,
        completedAt,
        operatorId: obrOperatorId,
        qcTargetMean,
        qcTargetSd,
        valueType: classifyValueType(primaryCode, value),
        unmapped: mapped.unmapped,
      });
    } else if (seg.name === 'NTE') {
      const note = decodeHl7Escapes((seg.fields[3] ?? '').trim());
      if (note) comments.push(note);
    }
  }

  if (skippedHistograms > 0) {
    deviceMetadata.histogramsSkipped = String(skippedHistograms);
  }

  // On Mindray BC-30 / BC-5150 QC messages, OBR-3 is often just File No. ("1", "2", "3")
  // while PID-3 carries the real Lot No. ("B1125H"). Normalize sampleId to "QC-<Lot>" for clarity.
  if (isQc) {
    if (!deviceMetadata.qcLot && patientId && patientId.length >= 3) {
      deviceMetadata.qcLot = patientId;
    }
    if (!deviceMetadata.qcExpDate && patientDob) {
      deviceMetadata.qcExpDate = patientDob;
    }
    if (/^\d{1,3}$/.test(sampleId) && deviceMetadata.qcLot) {
      deviceMetadata.qcFileNo = sampleId;
      sampleId = `QC-${deviceMetadata.qcLot}`;
    }
    if (!deviceMetadata.qcControlName && deviceMetadata.qcLot) {
      const lvl = (deviceMetadata.qcLevel ?? '').trim().toUpperCase();
      const lvlLabel = lvl === 'L' ? 'Low' : lvl === 'M' || lvl === 'N' ? 'Normal' : lvl === 'H' ? 'High' : lvl;
      deviceMetadata.qcControlName = lvlLabel ? `QC ${lvlLabel} (${deviceMetadata.qcLot})` : `QC ${deviceMetadata.qcLot}`;
    }
  }

  // On Mindray BC-5150 / BC-20s/30s without a barcode scanner, OBR-3 is often just the daily counter ("1", "2", "3"),
  // while the analyst types Patient Name / MCU / LK ID into Name (PID-5) or Patient ID (PID-3).
  if (sampleId === 'UNKNOWN' && (patientName || patientId)) {
    sampleId = patientName || patientId!;
  } else if (/^\d{1,4}$/.test(sampleId) && !isQc) {
    const preferred =
      (patientId && /^(MCU|PM|LK)-/i.test(patientId) ? patientId : undefined) ||
      patientName ||
      patientId;
    if (preferred && !/^\d{1,4}$/.test(preferred)) {
      deviceMetadata.dailySampleNo = sampleId;
      sampleId = preferred;
    }
  }

  if (items.length === 0) {
    return { kind: 'ignored' };
  }

  const classification = classifySampleForHematology(sampleId, patientName, isQc);
  if (classification.skip) {
    isQc = true;
  } else if (classification.suspiciousQc && !comments.includes('dicurigai QC, cek manual')) {
    comments.push('dicurigai QC, cek manual');
  }

  const bloodMode = (deviceMetadata.bloodMode ?? '').toUpperCase();
  const sampleType = bloodMode === 'P' ? 'PREDILUTED' : 'WHOLE_BLOOD';

  return {
    kind: 'result',
    result: {
      instrumentId: instrument.id,
      instrumentName: instrument.name,
      driver: 'mindray-bc20s-30s',
      protocol: 'HL7-MLLP',
      receivedAt: new Date().toISOString(),
      sampleId,
      patientId,
      patientName,
      patientDob,
      patientGender,
      sampleType,
      isQc,
      items,
      comments,
      deviceMetadata,
    },
  };
}

/**
 * Builds Mindray BC-20s/BC-30s Bidirectional Inquiry Response (ORR^O02).
 * Per Mindray V1.0 Manual §4.6.5:
 * - MSH-9 = ORR^O02, MSH-11 = P, MSH-12 = 2.3.1, MSH-18 = UNICODE
 * - MSA-1 = AA, MSA-2 = incoming MSH-10
 * - If order is found: PID, PV1, ORC|AF|<SampleID>, OBR|1|<SampleID>||00001^Automated Count^99MRC|...|HM, OBX (Blood Mode, Test Mode)
 * - ORC-2 and OBR-2 MUST both equal <SampleID>.
 */
export function buildMindrayBc20s30sOrrResponse(
  incoming: ParsedHl7Message,
  order: LisOrderInfo | null,
  sampleId: string,
  instrument: InstrumentConfig
): string {
  const ts = formatHl7Timestamp();
  const receivingApp = String(instrument.options?.receivingApp ?? 'LIS-BRIDGE');
  const receivingFacility = String(instrument.options?.receivingFacility ?? 'PATKLIN');
  const defaultBloodMode = String(instrument.options?.defaultBloodMode ?? 'W');
  const defaultTestMode = String(instrument.options?.defaultTestMode ?? 'CBC+DIFF');

  const msh = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    receivingApp,
    receivingFacility,
    incoming.sendingApp || '',
    incoming.sendingFacility || '',
    ts,
    '',
    'ORR^O02',
    `ORR${ts}`,
    'P',
    '2.3.1',
    '',
    '',
    '',
    '',
    '',
    'UNICODE',
  ].join('|');

  const msa = `MSA|AA|${incoming.messageControlId}`;

  if (!order) {
    return `${msh}\r${msa}\r`;
  }

  const resolvedSampleId = (sampleId || order.sampleId).trim();
  const patientId = (order.patientId ?? '').trim();
  const fullName = [order.patientLastName ?? '', order.patientFirstName ?? ''].filter(Boolean).join(' ').trim();
  const pidName = fullName ? `^${fullName}` : '';
  const pidDob = formatDobForMindray(order.patientDob);
  const pidSex = formatGenderForMindray(order.patientGender);

  const pid = ['PID', '1', '', patientId ? `${patientId}^^^^MR` : '', '', pidName, '', pidDob, pidSex].join('|');
  const pv1 = 'PV1|1||';
  const orc = `ORC|AF|${resolvedSampleId}`;

  // OBR-1=1, OBR-2=SampleID (MUST match ORC-2), OBR-4=00001^Automated Count^99MRC, OBR-24=HM
  const obrFields = new Array<string>(25).fill('');
  obrFields[0] = 'OBR';
  obrFields[1] = '1';
  obrFields[2] = resolvedSampleId;
  obrFields[4] = '00001^Automated Count^99MRC';
  obrFields[24] = 'HM';
  const obr = obrFields.join('|');

  const obx1 = `OBX|1|IS|08002^Blood Mode^99MRC||${defaultBloodMode}||||||F`;
  const obx2 = `OBX|2|IS|08003^Test Mode^99MRC||${defaultTestMode}||||||F`;

  return [msh, msa, pid, pv1, orc, obr, obx1, obx2].join('\r') + '\r';
}
