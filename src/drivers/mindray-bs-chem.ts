import type { ParsedHl7Message } from '../engines/hl7-mllp.ts';
import { classifySampleForHematology } from '../lis/hematology-rules.ts';
import type {
  InstrumentConfig,
  LisOrderInfo,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingEntry,
  TestMappingsConfig,
} from '../types.ts';

/**
 * Mindray BS-Series Chemistry Analyzer Driver
 * Compliant with: "LIS Interface Manual — Chemistry Analyzer" P/N: 046-000978-00(3.0) (Issued 2014-12)
 *
 * Supports BOTH protocols defined in the official manual:
 *  1. Part 1 — HL7 v2.3.1 over MLLP (<0x0B> ... <0x1C><0x0D>):
 *     - ORU^R01 -> ACK^R01 (MSH-16: 0=Sample, 1=Calibration, 2=QC; MSA-6 status code 0)
 *     - QRY^Q02 -> QCK^Q02 (+ DSR^Q03 with DSP|1..29+ & DSC| when found)
 *     - ACK^Q03 -> no reply
 *  2. Part 2 — ASTM E1394-97 (<ENQ>/<ACK>/<STX>FN...<ETX><CS><CR><LF>/<EOT>):
 *     - H-12: PR=Patient Result, QR=QC Result, CR=Calibration Result, RQ=Host Query, QA/SA=Query Reply
 *     - P, O, R, C, Q, L records
 */

export interface MindrayBsChemHl7Outcome {
  kind: 'result' | 'calibration' | 'query' | 'ack' | 'ignored';
  result?: NormalizedLabMessage;
  results?: NormalizedLabMessage[];
  ack?: string;
  querySampleId?: string;
  queryStartTime?: string;
  queryEndTime?: string;
  isGroupQuery?: boolean;
}

export interface MindrayBsChemAstmOutcome {
  kind: 'result' | 'calibration' | 'query' | 'ignored';
  result?: NormalizedLabMessage;
  querySampleIds?: string[];
  senderId?: string;
}

function nowHl7Timestamp(): string {
  const d = new Date();
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
    String(d.getSeconds()).padStart(2, '0'),
  ].join('');
}

function lookupChemistryMapping(
  mappings: TestMappingsConfig,
  ...candidates: Array<string | undefined>
): { key: string; entry: TestMappingEntry } | null {
  const primary = mappings['mindray-bs-chem'] ?? {};
  const fallback = mappings['diasys-r910'] ?? {};
  const tables = [primary, fallback];

  const expanded: string[] = [];
  for (const raw of candidates) {
    const cleaned = (raw ?? '').trim();
    if (!cleaned) continue;
    expanded.push(cleaned);
    // Strip parenthetical method names like "Glucose (GOD-POD Method)" or "Creatinine (Sarcosine Oxidase Method)"
    const noParen = cleaned.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
    if (noParen && noParen !== cleaned) expanded.push(noParen);
  }

  for (const cleaned of expanded) {
    const upper = cleaned.toUpperCase();
    const compact = upper.replace(/[\s_-]+/g, '');
    for (const table of tables) {
      if (table[cleaned]) return { key: cleaned, entry: table[cleaned] };
      if (table[upper]) return { key: upper, entry: table[upper] };
      for (const [k, v] of Object.entries(table)) {
        const kUp = k.toUpperCase();
        if (kUp === upper || kUp.replace(/[\s_-]+/g, '') === compact) {
          return { key: k, entry: v };
        }
      }
    }
  }

  // Fallback: match by configured BS-240 Channel No. (OBX-3) when OBX-4 test name did not match
  for (const cleaned of expanded) {
    for (const table of tables) {
      for (const [k, v] of Object.entries(table)) {
        if (v.channelNo && v.channelNo.trim() === cleaned) {
          return { key: k, entry: v };
        }
      }
    }
  }
  return null;
}

function applyMappingConversion(
  rawValue: string,
  rawUnit: string,
  mapping?: TestMappingEntry
): { value: string; unit: string } {
  let value = rawValue.trim();
  let unit = rawUnit.trim();
  const num = Number(value.replace(',', '.'));

  if (mapping?.multiplier && Number.isFinite(num)) {
    const unitRule = mapping.applyMultiplierIfUnitMatches;
    let shouldApply = !unitRule;
    if (unitRule) {
      const rules = Array.isArray(unitRule) ? unitRule : [unitRule];
      const unitLower = unit.toLowerCase();
      shouldApply = rules.some((r) =>
        mapping.exactUnitMatch ? unitLower === r.toLowerCase() : unitLower.includes(r.toLowerCase())
      );
    }
    if (shouldApply) {
      const scaled = num * mapping.multiplier;
      value =
        typeof mapping.decimals === 'number'
          ? scaled.toFixed(mapping.decimals)
          : String(Number(scaled.toFixed(4)));
      if (mapping.targetUnit) {
        unit = mapping.targetUnit;
      }
      return { value, unit: unit || mapping?.targetUnit || '' };
    }
  }

  // Round raw 6-decimal Mindray BS-240 floats (e.g. "3.360198" -> "3.36", "61.417638" -> "61.4")
  if (Number.isFinite(num) && /^-?\d+\.\d{4,}$/.test(value)) {
    if (typeof mapping?.decimals === 'number') {
      value = num.toFixed(mapping.decimals);
    } else {
      value = cleanNumericTrailingZeros(value);
      if (/^-?\d+\.\d{4,}$/.test(value)) {
        value = num.toFixed(2);
      }
    }
  }

  return { value, unit: unit || mapping?.targetUnit || '' };
}

function normalizeAbnormalFlag(flag?: string): string | undefined {
  const f = (flag ?? '').trim().toUpperCase();
  if (!f || f === 'N' || f === 'NORMAL' || f === 'NORMALE') return undefined;
  return f;
}

function cleanNumericTrailingZeros(raw: string): string {
  const s = raw.trim();
  if (!/^-?\d+\.\d+$/.test(s)) return s;
  // Mindray BS-240 often sends 6 decimal places like "57.000000" or "98.200000"
  if (!/000$/.test(s)) return s;
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : s;
}

function cleanPatientName(raw?: string): string | undefined {
  const s = (raw ?? '')
    .split('^')
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || undefined;
}

/**
 * Builds Mindray BS-series compliant ACK^R01 (P/N 046-000978-00(3.0), pp. 12–13, 33–35):
 * - Mirrors MSH-16 (0=Sample, 1=Calibration, 2=QC)
 * - MSA|AA|<MSH-10>|Message accepted|||0
 */
export function buildMindrayBsChemAck(
  incoming: ParsedHl7Message,
  ackCode: 'AA' | 'AE' | 'AR' = 'AA',
  statusText = 'Message accepted',
  statusCode = '0'
): string {
  const msh = incoming.segments.find((s) => s.name === 'MSH');
  const resultType = msh?.fields[16] ?? '0';
  const ts = nowHl7Timestamp();
  const receivingApp = incoming.sendingApp || 'Company';
  const receivingFacility = incoming.sendingFacility || 'Product';
  const charSet = incoming.characterSet || 'ASCII';

  const mshOut = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    '',
    '',
    receivingApp,
    receivingFacility,
    ts,
    '',
    'ACK^R01',
    incoming.messageControlId || '1',
    incoming.processingId || 'P',
    incoming.version || '2.3.1',
    '',
    '',
    '',
    resultType,
    '',
    charSet,
    '',
    '',
    '',
  ].join('|');

  const msaOut = ['MSA', ackCode, incoming.messageControlId || '1', statusText, '', '', statusCode].join('|');
  return `${mshOut}\r${msaOut}\r`;
}

/**
 * Parses an incoming Mindray BS Chemistry Analyzer HL7 v2.3.1 message.
 */
export function parseMindrayBsChemHl7Message(
  hl7: ParsedHl7Message,
  inst: InstrumentConfig,
  mappings: TestMappingsConfig
): MindrayBsChemHl7Outcome {
  const msgType = hl7.messageType.toUpperCase();

  // Analyzer acknowledging our DSR^Q03 -> do NOT reply
  if (msgType.startsWith('ACK')) {
    return { kind: 'ack' };
  }

  // Host Query: QRY^Q02 (Single barcode in QRD-8, single Sample ID in QRF-4/QRF-5, or group query by QRF-2/QRF-3 time range)
  if (msgType.startsWith('QRY')) {
    const qrd = hl7.segments.find((s) => s.name === 'QRD');
    const qrf = hl7.segments.find((s) => s.name === 'QRF');
    let queryId = (qrd?.fields[8] ?? '').trim();
    if (!queryId) {
      const startId = (qrf?.fields[4] ?? '').trim();
      const endId = (qrf?.fields[5] ?? '').trim();
      if (startId && (!endId || startId === endId)) {
        queryId = startId;
      }
    }
    return {
      kind: 'query',
      querySampleId: queryId || undefined,
      queryStartTime: (qrf?.fields[2] ?? '').trim() || undefined,
      queryEndTime: (qrf?.fields[3] ?? '').trim() || undefined,
      isGroupQuery: !queryId,
    };
  }

  if (!msgType.startsWith('ORU')) {
    return { kind: 'ignored' };
  }

  const msh = hl7.segments.find((s) => s.name === 'MSH');
  const pid = hl7.segments.find((s) => s.name === 'PID');
  const obr = hl7.segments.find((s) => s.name === 'OBR');
  const obxSegments = hl7.segments.filter((s) => s.name === 'OBX');

  const msh16 = (msh?.fields[16] ?? '0').trim();
  const ack = buildMindrayBsChemAck(hl7, 'AA', 'Message accepted', '0');

  // MSH-16 === '1' -> Calibration result (MSH + OBR only)
  if (msh16 === '1') {
    return { kind: 'calibration', ack };
  }

  const deviceMetadata: Record<string, string> = {};
  if (hl7.sendingApp) deviceMetadata.sendingApp = hl7.sendingApp;
  if (hl7.sendingFacility) deviceMetadata.sendingFacility = hl7.sendingFacility;
  if (obr?.fields[4]) deviceMetadata.universalServiceId = obr.fields[4];

  // MSH-16 === '2' -> QC result (MSH + OBR only; OBR-2=testNo, OBR-3=testName, OBR-13=controlNames,
  // OBR-14=lotNos, OBR-15=expDates, OBR-17=levels, OBR-18=means, OBR-19=sds, OBR-20=qcResults).
  // Mindray BS-240 may pack multiple control levels (e.g. CCM Lv1^CCM Lv2) in one OBR separated by '^'.
  // Emit one NormalizedLabMessage per control so each level/lot is evaluated separately for Westgard & Levey-Jennings.
  if (msh16 === '2') {
    const testNo = (obr?.fields[2] ?? '').trim();
    const testName = (obr?.fields[3] ?? '').trim();
    const controlNames = (obr?.fields[13] ?? 'QC').split('^').map((s) => s.trim());
    const lotNos = (obr?.fields[14] ?? '').split('^').map((s) => s.trim());
    const expDates = (obr?.fields[15] ?? '').split('^').map((s) => s.trim());
    const levels = (obr?.fields[17] ?? '').split('^').map((s) => s.trim());
    const means = (obr?.fields[18] ?? '').split('^').map((s) => s.trim());
    const sds = (obr?.fields[19] ?? '').split('^').map((s) => s.trim());
    const qcVals = (obr?.fields[20] ?? '').split('^').map((v) => v.trim());
    const mapped = lookupChemistryMapping(mappings, testName, testNo);
    const completedAt = (obr?.fields[7] ?? '').trim() || undefined;

    const qcMessages: NormalizedLabMessage[] = [];
    for (let idx = 0; idx < qcVals.length; idx++) {
      const rawVal = qcVals[idx];
      if (!rawVal) continue;
      const ctrlName = controlNames[idx] || controlNames[0] || `QC${idx + 1}`;
      const lot = lotNos[idx] || lotNos[0] || '';
      const exp = expDates[idx] || expDates[0] || '';
      const lvl = levels[idx] || levels[0] || '';
      const mean = means[idx] || '';
      const sd = sds[idx] || '';

      const converted = applyMappingConversion(rawVal, mapped?.entry.targetUnit ?? '', mapped?.entry);
      const cleanedVal = cleanNumericTrailingZeros(converted.value);
      const perCtrlMeta: Record<string, string> = { ...deviceMetadata };
      if (ctrlName) perCtrlMeta.qcControlName = ctrlName;
      if (lot) perCtrlMeta.qcLot = lot;
      if (exp) perCtrlMeta.qcExpDate = exp;
      // Prefer explicit Lv1/Lv2/Lv3 in controlName (e.g. "CCM Lv2") over raw OBR-17 ("H") when present
      if (/\b(?:LV|LEVEL)\s*[123]\b/i.test(ctrlName)) {
        perCtrlMeta.qcLevel = ctrlName;
      } else if (lvl) {
        perCtrlMeta.qcLevel = lvl;
      }
      if (mean) perCtrlMeta.qcTargetMean = cleanNumericTrailingZeros(mean);
      if (sd) perCtrlMeta.qcTargetSd = cleanNumericTrailingZeros(sd);

      const item: NormalizedResultItem = {
        rawCode: testName || testNo || `QC-${idx + 1}`,
        lisCode: mapped?.entry.lisCode ?? (testName || testNo || 'QC').toUpperCase(),
        lisCodeAliases: mapped?.entry.lisCodeAliases,
        name: mapped?.entry.name ?? (testName || `QC ${testNo}`),
        loinc: mapped?.entry.loinc,
        value: cleanedVal,
        unit: converted.unit || mapped?.entry.targetUnit || undefined,
        valueType: Number.isFinite(Number(cleanedVal.replace(',', '.'))) ? 'numeric' : 'qualitative',
        completedAt,
        unmapped: !mapped,
      };

      const sampleLabel = lot && !ctrlName.includes(lot) ? `QC-${ctrlName} ${lot}` : `QC-${ctrlName}`;
      qcMessages.push({
        instrumentId: inst.id,
        instrumentName: inst.name,
        driver: inst.driver,
        protocol: 'HL7-MLLP',
        receivedAt: new Date().toISOString(),
        sampleId: sampleLabel,
        isQc: true,
        items: [item],
        comments: [`Mindray BS QC (${ctrlName}${lot ? ` Lot ${lot}` : ''})`],
        deviceMetadata: perCtrlMeta,
      });
    }

    if (qcMessages.length === 0) {
      return { kind: 'ignored', ack };
    }

    return {
      kind: 'result',
      ack,
      result: qcMessages[0],
      results: qcMessages,
    };
  }

  // MSH-16 === '0' (or empty) -> Sample test result
  const barcode = (obr?.fields[2] ?? '').trim();
  const fillerOrderNo = (obr?.fields[3] ?? '').trim();
  const patientId = (pid?.fields[2] ?? '').trim() || undefined;
  const patientName = cleanPatientName(pid?.fields[5]);
  let sampleId = barcode || fillerOrderNo || patientId || 'UNKNOWN';
  // Without barcode scanner, OBR-2 is empty and OBR-3 is often a daily sequence ("1", "32");
  // prefer PID-5 patientName (e.g. "KARYA 001", "DENI M RAMDANI 002") over daily counter.
  if (!barcode && /^\d{1,4}$/.test(sampleId)) {
    const preferred =
      (patientId && /^(MCU|PM|LK)-/i.test(patientId) ? patientId : undefined) ||
      patientName ||
      patientId;
    if (preferred && !/^\d{1,4}$/.test(preferred)) {
      deviceMetadata.dailySampleNo = sampleId;
      sampleId = preferred;
    }
  }
  const sampleType = (obr?.fields[15] ?? '').trim() || undefined;
  const obrObsTime = (obr?.fields[7] ?? '').trim() || undefined;
  if (obr?.fields[10]) deviceMetadata.samplePosition = obr.fields[10].trim();

  const skipCheck = classifySampleForHematology(sampleId, patientName, false);
  const isQc = skipCheck.skip;

  const items: NormalizedResultItem[] = [];
  for (const obx of obxSegments) {
    const valType = (obx.fields[2] ?? 'NM').trim().toUpperCase();
    const testId = (obx.fields[3] ?? '').trim();
    const testName = (obx.fields[4] ?? '').trim();
    const rawVal = (obx.fields[5] ?? '').trim();
    const rawUnit = (obx.fields[6] ?? '').trim();
    const refRange = (obx.fields[7] ?? '').trim() || undefined;
    const abnormalFlag = normalizeAbnormalFlag(obx.fields[8]);
    const qualitativeProb = (obx.fields[9] ?? '').trim();
    const resultStatus = (obx.fields[11] ?? 'F').trim() || 'F';
    const completedAt = (obx.fields[14] ?? '').trim() || obrObsTime;
    const operatorId = (obx.fields[16] ?? '').trim() || undefined;
    const isRerun = (obx.fields[17] ?? '').trim() === '1';

    // Serum Index (SI): OBX-5 is "L^H^I" -> store as metadata, not as a clinical test item
    if (testName.toUpperCase() === 'SI' && rawVal.includes('^')) {
      deviceMetadata.serumIndex = rawVal;
      continue;
    }

    const effectiveRawVal = rawVal || qualitativeProb;
    if (!effectiveRawVal) continue;

    const mapped = lookupChemistryMapping(mappings, testName, testId);
    const converted = applyMappingConversion(effectiveRawVal, rawUnit, mapped?.entry);
    const cleanedVal = valType === 'NM' ? cleanNumericTrailingZeros(converted.value) : converted.value;
    const rawCode = testName || testId;
    const isNumeric = valType === 'NM' && Number.isFinite(Number(cleanedVal.replace(',', '.')));

    const item: NormalizedResultItem = {
      rawCode,
      lisCode: mapped?.entry.lisCode ?? rawCode.toUpperCase(),
      lisCodeAliases: mapped?.entry.lisCodeAliases,
      name: mapped?.entry.name ?? (testName || testId),
      loinc: mapped?.entry.loinc,
      value: cleanedVal,
      unit: converted.unit || undefined,
      referenceRange: refRange,
      abnormalFlag,
      resultStatus,
      valueType: isNumeric ? 'numeric' : 'qualitative',
      completedAt,
      operatorId,
      unmapped: !mapped,
    };

    // Per Mindray BS-series Section 1.2.5: rerun sends original + rerun OBX; replace with latest rerun result
    const existingIdx = items.findIndex((x) => x.lisCode === item.lisCode && x.rawCode === item.rawCode);
    if (existingIdx >= 0) {
      if (isRerun) {
        items[existingIdx] = item;
      }
    } else {
      items.push(item);
    }
  }

  if (items.length === 0) {
    return { kind: 'ignored', ack };
  }

  return {
    kind: 'result',
    ack,
    result: {
      instrumentId: inst.id,
      instrumentName: inst.name,
      driver: inst.driver,
      protocol: 'HL7-MLLP',
      receivedAt: new Date().toISOString(),
      sampleId,
      patientId,
      patientName,
      patientDob: (pid?.fields[7] ?? '').trim() || undefined,
      patientGender: (pid?.fields[8] ?? '').trim() || undefined,
      sampleType,
      isQc,
      items,
      comments: [],
      deviceMetadata,
    },
  };
}

// Daily deterministic positive integer allocator for BS-240 DSP|22 (Sample ID)
// Starts at 1001 to avoid colliding with manual sample IDs (1..999) entered earlier in the day.
let bsSampleSeqDate = '';
let bsSampleSeqNext = 1001;
const bsSampleSeqByBarcode = new Map<string, number>();

function allocateBsSampleId(barcode: string, ts: string): number {
  const dayKey = ts.slice(0, 8);
  if (bsSampleSeqDate !== dayKey) {
    bsSampleSeqDate = dayKey;
    bsSampleSeqNext = 1001;
    bsSampleSeqByBarcode.clear();
  }
  const key = barcode.trim().toUpperCase();
  const existing = bsSampleSeqByBarcode.get(key);
  if (existing !== undefined) return existing;
  const allocated = bsSampleSeqNext++;
  bsSampleSeqByBarcode.set(key, allocated);
  return allocated;
}

function buildQckQ02(incoming: ParsedHl7Message, ts: string, qakStatus: 'OK' | 'NF'): string {
  const receivingApp = incoming.sendingApp || 'Company';
  const receivingFacility = incoming.sendingFacility || 'Product';
  const charSet = incoming.characterSet || 'ASCII';
  const ctrlId = incoming.messageControlId || '1';

  const qckMsh = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    '',
    '',
    receivingApp,
    receivingFacility,
    ts,
    '',
    'QCK^Q02',
    ctrlId,
    'P',
    incoming.version || '2.3.1',
    '',
    '',
    '',
    '',
    '',
    charSet,
    '',
    '',
    '',
  ].join('|');

  return [
    qckMsh,
    `MSA|AA|${ctrlId}|Message accepted|||0|`,
    'ERR|0|',
    `QAK|SR|${qakStatus}|`,
  ].join('\r') + '\r';
}

function buildSingleDsrQ03(
  incoming: ParsedHl7Message,
  order: LisOrderInfo,
  queriedSampleId: string,
  ts: string,
  dscPointer: string
): string {
  const receivingApp = incoming.sendingApp || 'Company';
  const receivingFacility = incoming.sendingFacility || 'Product';
  const charSet = incoming.characterSet || 'ASCII';
  const ctrlId = incoming.messageControlId || '1';
  const qrd = incoming.segments.find((s) => s.name === 'QRD');
  const qrf = incoming.segments.find((s) => s.name === 'QRF');

  const uniqueTests = Array.from(new Set(order.tests.map((t) => t.trim()).filter(Boolean)));

  // Per Mindray BS-series v4.0 spec (Section 1.3.2): MSH-15 is empty for QRY^Q02 query responses
  // ('P' is only used when LIS pushes unsolicited orders without a QRY^Q02).
  const dsrMsh = [
    'MSH',
    incoming.encodingChars || '^~\\&',
    '',
    '',
    receivingApp,
    receivingFacility,
    ts,
    '',
    'DSR^Q03',
    ctrlId,
    'P',
    incoming.version || '2.3.1',
    '',
    '',
    '',
    '',
    '',
    charSet,
    '',
    '',
    '',
  ].join('|');

  const qrdLine = qrd
    ? qrd.fields.join('|')
    : `QRD|${ts}|R|D|1|||RD|${queriedSampleId}|OTH|||T|`;
  const qrfLine = qrf
    ? qrf.fields.join('|')
    : `QRF|${receivingFacility}|${ts}|${ts}|||RCT|COR|ALL||`;

  const barcode = (order.sampleId || queriedSampleId).trim();
  const patientName = [order.patientFirstName, order.patientLastName]
    .filter(Boolean)
    .join(' ')
    .trim()
    .slice(0, 32);
  const dob = order.patientDob ? `${order.patientDob.replace(/\D/g, '').slice(0, 8)}000000` : '';
  const sampleTypeMap: Record<string, string> = { S: 'serum', P: 'plasma', U: 'urine', C: 'CSF' };
  const sampleType = sampleTypeMap[(order.sampleType ?? 'S').toUpperCase()] ?? 'serum';
  const stat = order.priority === 'S' ? 'Y' : 'N';
  const bsSex = order.patientGender === 'M' ? 'M' : order.patientGender === 'F' ? 'F' : 'O';
  const numericSampleId = order.numericSampleId ?? allocateBsSampleId(barcode, ts);

  const dspValues: Record<number, string> = {
    1: order.patientId ?? '',
    3: patientName,
    4: dob,
    5: bsSex,
    15: 'outpatient',
    21: barcode,
    22: String(numericSampleId),
    23: ts,
    24: stat,
    26: sampleType,
  };

  const dspLines: string[] = [];
  for (let seq = 1; seq <= 28; seq++) {
    dspLines.push(`DSP|${seq}||${dspValues[seq] ?? ''}|||`);
  }
  uniqueTests.forEach((testCode, idx) => {
    dspLines.push(`DSP|${29 + idx}||${testCode}^^^|||`);
  });

  return [
    dsrMsh,
    `MSA|AA|${ctrlId}|Message accepted|||0|`,
    'ERR|0|',
    'QAK|SR|OK|',
    qrdLine,
    qrfLine,
    ...dspLines,
    `DSC|${dscPointer}|`,
  ].join('\r') + '\r';
}

/**
 * Builds QCK^Q02 (+ DSR^Q03 when order found) in response to Mindray BS Chemistry single-sample QRY^Q02
 * (P/N 046-000977-00(4.0), pp. 29–42 & P/N 046-000978-00(3.0), pp. 29–30, 36–41).
 */
export function buildMindrayBsChemQueryResponses(
  incoming: ParsedHl7Message,
  order: LisOrderInfo | null,
  queriedSampleId: string
): string[] {
  const ts = nowHl7Timestamp();
  const uniqueTests = order
    ? Array.from(new Set(order.tests.map((t) => t.trim()).filter(Boolean)))
    : [];
  const qck = buildQckQ02(incoming, ts, order && uniqueTests.length > 0 ? 'OK' : 'NF');
  if (!order || uniqueTests.length === 0) {
    return [qck];
  }
  const dsr = buildSingleDsrQ03(incoming, order, queriedSampleId, ts, '');
  return [qck, dsr];
}

/**
 * Builds QCK^Q02 + sequenced DSR^Q03 messages for Mindray BS Chemistry group download (by time range).
 * Per Mindray BS-series v4.0 spec (Section 1.3.2, pp. 42–46):
 * - Intermediate DSR messages carry DSC|1|, DSC|2|, ...
 * - The final DSR message carries DSC|| (empty) to signal end of batch.
 * - Analyzer sends ACK^Q03 after each DSR^Q03 before receiving the next one.
 */
export function buildMindrayBsChemGroupQueryResponses(
  incoming: ParsedHl7Message,
  orders: LisOrderInfo[]
): { qck: string; dsrs: string[] } {
  const ts = nowHl7Timestamp();
  const validOrders = orders.filter((o) => o.tests.some((t) => t.trim().length > 0));
  if (validOrders.length === 0) {
    return { qck: buildQckQ02(incoming, ts, 'NF'), dsrs: [] };
  }
  const qck = buildQckQ02(incoming, ts, 'OK');
  const dsrs = validOrders.map((order, idx) => {
    const isLast = idx === validOrders.length - 1;
    const dscPointer = isLast ? '' : String(idx + 1);
    return buildSingleDsrQ03(incoming, order, order.sampleId, ts, dscPointer);
  });
  return { qck, dsrs };
}

/**
 * Part 2: Parses Mindray BS Chemistry Analyzer ASTM E1394-97 records
 * (P/N 046-000978-00(3.0), pp. 49–81).
 */
export function parseMindrayBsChemAstmMessage(
  records: string[],
  inst: InstrumentConfig,
  mappings: TestMappingsConfig
): MindrayBsChemAstmOutcome {
  const header = records.find((r) => r.startsWith('H|'));
  const hFields = header ? header.split('|') : [];
  const senderId = (hFields[4] ?? '').trim();
  const processingId = (hFields[11] ?? 'PR').trim().toUpperCase();

  // CR = Calibration result -> skip
  if (processingId === 'CR') {
    return { kind: 'calibration', senderId };
  }

  // RQ = Host query (Q|1|PatientID^SampleBarcode|...|O or A)
  const qRecords = records.filter((r) => r.startsWith('Q|'));
  if (processingId === 'RQ' || qRecords.length > 0) {
    const querySampleIds: string[] = [];
    for (const q of qRecords) {
      const f = q.split('|');
      const status = (f[12] ?? 'O').trim().toUpperCase();
      if (status === 'A') continue; // Cancel inquiry
      const parts = (f[2] ?? '').split('^');
      const barcode = (parts[1] || parts[0] || '').trim();
      if (barcode) querySampleIds.push(barcode);
    }
    return { kind: 'query', querySampleIds, senderId };
  }

  const pRec = records.find((r) => r.startsWith('P|'));
  const oRec = records.find((r) => r.startsWith('O|'));
  const rRecs = records.filter((r) => r.startsWith('R|'));
  const cRecs = records.filter((r) => r.startsWith('C|'));

  const pFields = pRec ? pRec.split('|') : [];
  const oFields = oRec ? oRec.split('|') : [];

  const patientId = (pFields[3] ?? '').trim() || undefined;
  const patientName = cleanPatientName(pFields[5]);
  const patientDob = (pFields[7] ?? '').split('^')[0]?.trim() || undefined;
  const patientGender = (pFields[8] ?? '').trim() || undefined;

  const oSampleParts = (oFields[2] ?? '').split('^');
  const sampleBarcode = (oFields[3] ?? '').trim();
  const sampleId = sampleBarcode || (oSampleParts[0] ?? '').trim() || patientId || 'UNKNOWN';
  const sampleType = (oFields[15] ?? '').trim() || undefined;

  const isQc = processingId === 'QR' || classifySampleForHematology(sampleId, patientName, false).skip;
  const comments = cRecs.map((c) => (c.split('|')[3] ?? '').trim()).filter(Boolean);
  const deviceMetadata: Record<string, string> = {};
  if (senderId) deviceMetadata.senderId = senderId;

  const items: NormalizedResultItem[] = [];
  for (const r of rRecs) {
    const f = r.split('|');
    const idParts = (f[2] ?? '').split('^');
    const assayNo = (idParts[0] ?? '').trim();
    const assayName = (idParts[1] ?? '').trim();
    const resultType = (idParts[3] ?? 'F').trim().toUpperCase(); // F=quantitative, I=qualitative

    const valParts = (f[3] ?? '').split('^');
    const rawVal = resultType === 'I' ? (valParts[1] || valParts[0] || '').trim() : (valParts[0] || '').trim();
    if (!rawVal) continue;

    const rawUnit = (f[4] ?? '').trim();
    const refRange = (f[5] ?? '').trim().replace('^', ' - ') || undefined;
    const abnormalFlag = normalizeAbnormalFlag(f[6]);
    const resultStatus = (f[8] ?? 'F').trim() || 'F';
    const completedAt = (f[12] ?? f[11] ?? '').trim() || undefined;

    const mapped = lookupChemistryMapping(mappings, assayName, assayNo);
    const converted = applyMappingConversion(rawVal, rawUnit, mapped?.entry);
    const rawCode = assayName || assayNo;
    const isNumeric = resultType !== 'I' && Number.isFinite(Number(converted.value.replace(',', '.')));

    items.push({
      rawCode,
      lisCode: mapped?.entry.lisCode ?? rawCode.toUpperCase(),
      lisCodeAliases: mapped?.entry.lisCodeAliases,
      name: mapped?.entry.name ?? (assayName || assayNo),
      loinc: mapped?.entry.loinc,
      value: converted.value,
      unit: converted.unit || undefined,
      referenceRange: refRange,
      abnormalFlag,
      resultStatus,
      valueType: isNumeric ? 'numeric' : 'qualitative',
      completedAt,
      unmapped: !mapped,
    });
  }

  if (items.length === 0) {
    return { kind: 'ignored', senderId };
  }

  return {
    kind: 'result',
    senderId,
    result: {
      instrumentId: inst.id,
      instrumentName: inst.name,
      driver: inst.driver,
      protocol: 'ASTM',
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
 * Part 2: Builds Mindray BS Chemistry Analyzer ASTM E1394-97 host query response (pp. 76–81).
 */
export function buildMindrayBsChemAstmOrderResponse(
  order: LisOrderInfo | null,
  queriedSampleId: string,
  senderId = 'LIS-BRIDGE^1.0^1'
): string[] {
  const ts = nowHl7Timestamp();
  if (!order || order.tests.length === 0) {
    return [
      `H|\\^&|||${senderId}|||||||QA|1394-97|${ts}`,
      'L|1|I',
    ];
  }

  const nameField = [order.patientLastName ?? '', order.patientFirstName ?? '', ''].join('^');
  const testList = order.tests.map((t) => `${t}^${t}^1^1`).join('\\');
  const sampleTypeMap: Record<string, string> = { S: 'serum', P: 'plasma', U: 'urine', C: 'CSF' };
  const sampleType = sampleTypeMap[(order.sampleType ?? 'S').toUpperCase()] ?? 'serum';
  const priority = order.priority === 'S' ? 'S' : 'R';

  return [
    `H|\\^&|||${senderId}|||||||SA|1394-97|${ts}`,
    `P|1||${order.patientId ?? ''}||${nameField}||${order.patientDob ?? ''}|${order.patientGender ?? 'U'}`,
    `O|1|${order.sampleId || queriedSampleId}^^|${order.sampleId || queriedSampleId}|${testList}|${priority}|${ts}|${ts}||||||||${sampleType}||||||||||Q`,
    'L|1|N',
  ];
}
