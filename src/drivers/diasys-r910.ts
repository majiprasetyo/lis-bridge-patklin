import type {
  InstrumentConfig,
  LisOrderInfo,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { applyUnitConversion, classifyValueType, resolveTestMapping } from './mapping.ts';

export interface DiasysR910ParseOutcome {
  kind: 'result' | 'query' | 'ignored';
  result?: NormalizedLabMessage;
  querySampleIds?: string[];
  senderId?: string;
}

function formatR910Timestamp(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
    String(date.getHours()).padStart(2, '0'),
    String(date.getMinutes()).padStart(2, '0'),
    String(date.getSeconds()).padStart(2, '0'),
  ].join('');
}

function extractR910TestCode(universalTestId: string): string {
  // DiaSys respons 910 manual (section 10.1.3): ^^^<CODE> (component 4)
  const parts = universalTestId.split('^');
  if (parts.length >= 4 && parts[3]?.trim()) {
    return parts[3].trim();
  }
  return parts.find((p) => p.trim().length > 0)?.trim() ?? universalTestId.trim();
}

export function parseDiasysR910Message(
  records: string[],
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): DiasysR910ParseOutcome {
  let senderId: string | undefined;
  let sampleId = 'UNKNOWN';
  let patientId: string | undefined;
  let patientName: string | undefined;
  let patientDob: string | undefined;
  let patientGender: string | undefined;
  let sampleType: string | undefined;
  let isQc = false;
  const items: NormalizedResultItem[] = [];
  const comments: string[] = [];
  const querySampleIds: string[] = [];
  const deviceMetadata: Record<string, string> = {};

  for (const line of records) {
    const fields = line.split('|');
    const type = fields[0]?.trim().toUpperCase();

    if (type === 'H') {
      if (fields[4]?.trim()) {
        senderId = fields[4].trim();
        deviceMetadata.sender = senderId;
      }
      if (fields[11]?.trim()) deviceMetadata.processingId = fields[11].trim();
      if (fields[12]?.trim()) deviceMetadata.version = fields[12].trim();
    } else if (type === 'Q') {
      // DiaSys R910 Query (manual p.186 & p.195): Q|1|^0042250371||||||||||O
      const rangeField = (fields[2] ?? '').trim();
      const parts = rangeField.split('^');
      const queriedSid = (parts[1] || parts[0] || '').trim();
      if (queriedSid && queriedSid.toUpperCase() !== 'ALL') {
        querySampleIds.push(queriedSid);
      }
    } else if (type === 'P') {
      if (fields[3]?.trim()) patientId = fields[3].trim();
      if (fields[5]?.trim()) patientName = fields[5].replace(/\^+/g, ' ').trim();
      if (fields[7]?.trim()) patientDob = fields[7].trim();
      if (fields[8]?.trim()) patientGender = fields[8].trim();
    } else if (type === 'O') {
      sampleId = (fields[2] || fields[3] || 'UNKNOWN').trim();
      if (fields[15]?.trim()) sampleType = fields[15].trim();
      const actionCode = (fields[11] ?? '').trim().toUpperCase();
      if (actionCode === 'Q') isQc = true;
    } else if (type === 'R') {
      const rawCode = extractR910TestCode(fields[2] ?? '');
      const value = (fields[3] ?? '').trim();
      if (!rawCode) continue;

      const mapped = resolveTestMapping(mappings, 'diasys-r910', rawCode);
      const converted = applyUnitConversion(value, fields[4]?.trim() || undefined, mapped.entry);
      items.push({
        rawCode,
        lisCode: mapped.lisCode,
        lisCodeAliases: mapped.lisCodeAliases,
        name: mapped.name,
        loinc: mapped.loinc,
        value: converted.value,
        unit: converted.unit,
        abnormalFlag: fields[6]?.trim() || undefined, // '<' or '>'
        resultStatus: fields[8]?.trim() || undefined, // F, V, W, X, I, Q
        operatorId: fields[10]?.trim() || undefined,
        completedAt: fields[12]?.trim() || undefined, // 12-char YYYYMMDDHHMM
        valueType: classifyValueType(rawCode, value),
        unmapped: mapped.unmapped,
      });
    } else if (type === 'C') {
      const comment = (fields[3] ?? '').trim();
      if (comment) comments.push(comment);
    }
  }

  if (querySampleIds.length > 0) {
    return {
      kind: 'query',
      querySampleIds,
      senderId,
    };
  }

  if (items.length === 0) {
    return { kind: 'ignored' };
  }

  return {
    kind: 'result',
    result: {
      instrumentId: instrument.id,
      instrumentName: instrument.name,
      driver: 'diasys-r910',
      protocol: 'ASTM',
      receivedAt: new Date().toISOString(),
      sampleId,
      patientId,
      patientName,
      patientDob,
      patientGender,
      sampleType: sampleType ?? String(instrument.options?.defaultSampleType ?? 'S'),
      isQc,
      items,
      comments,
      deviceMetadata,
    },
  };
}

/**
 * Builds an ASTM/ISO order response message for DiaSys respons 910 Host Query (IDEE)
 * matching the official Operator's Manual v2.2.3.3 (pages 186-193).
 */
export function buildDiasysR910OrderResponse(
  order: LisOrderInfo | null,
  queriedSampleId: string,
  instrument: InstrumentConfig,
  receiverId?: string
): string[] {
  const lisId = String(instrument.options?.lisIdentifier ?? 'LIS-PATKLIN');
  const targetId = receiverId || String(instrument.options?.instrumentIdentifier ?? 'DiasysTech^R910');
  const ts = formatR910Timestamp();

  const header = `H|\\^&|||${lisId}|||||${targetId}||P|E1394-97|${ts}`;

  if (!order || order.tests.length === 0) {
    // No pending worklist for queried barcode -> send empty terminator (R910 logs No Answer / skips)
    return [header, 'L|1|N'];
  }

  const nameParts = [order.patientLastName ?? '', order.patientFirstName ?? ''];
  const formattedName = nameParts[1] ? `${nameParts[0]}^${nameParts[1]}` : nameParts[0];

  // P|1||<PID>||<Last^First>||<DOB>|<Gender>
  const patient = `P|1||${order.patientId ?? ''}||${formattedName}||${order.patientDob ?? ''}|${order.patientGender ?? 'U'}`;

  // O.5 Universal Test ID: ^^^CODE1\^^^CODE2
  const testList = order.tests.map((code) => `^^^${code.trim()}`).join('\\');
  const priority = order.priority ?? 'R';
  const sampleType = order.sampleType ?? String(instrument.options?.defaultSampleType ?? 'S');

  // 26 fields matching O record layout (9.4.1..9.4.26): O|1|SID||tests|priority||||||||||sampleType||||||||||O
  const orderFields = new Array<string>(26).fill('');
  orderFields[0] = 'O';
  orderFields[1] = '1';
  orderFields[2] = queriedSampleId;
  orderFields[4] = testList;
  orderFields[5] = priority;
  orderFields[15] = sampleType;
  orderFields[25] = 'O';

  return [header, patient, orderFields.join('|'), 'L|1|N'];
}
