import type {
  InstrumentConfig,
  NormalizedLabMessage,
  NormalizedResultItem,
  TestMappingsConfig,
} from '../types.ts';
import { resolveTestMapping } from './mapping.ts';

/**
 * Caretium XC-A30 Automated ESR (Laju Endap Darah / LED) Analyzer Driver
 * RS-232 Serial: typically 19200 bps (or 9600 bps), 8-N-1, ASCII stream.
 *
 * Supports:
 *  1. Standard Caretium XC-A30 LIS line format:
 *     `<HoleNo> <SeqNo> <SampleID> <ESRValue>` (space, tab, or comma separated)
 *     e.g. `06 001 000000000000000001 37`
 *  2. Labeled / print-block format:
 *     `ID: 001` / `NO: 001` / `Sample ID: ...` + `ESR: 37 mm/h` / `LED: 37` / `Result: 37`
 */
export function parseCaretiumXca30Block(
  rawText: string,
  instrument: InstrumentConfig,
  mappings: TestMappingsConfig
): NormalizedLabMessage[] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return [];

  const mapped = resolveTestMapping(mappings, 'caretium-xca30', 'ESR');
  const buildMsg = (
    sampleId: string,
    esrVal: string,
    meta: Record<string, string>,
    measuredAt?: string
  ): NormalizedLabMessage => {
    const cleanVal = esrVal.trim().replace(',', '.');
    const isNumeric = /^-?\d+(?:\.\d+)?$/.test(cleanVal);
    const item: NormalizedResultItem = {
      rawCode: 'ESR',
      lisCode: mapped.unmapped ? 'LED' : mapped.lisCode,
      lisCodeAliases: mapped.lisCodeAliases ?? ['ESR'],
      name: mapped.unmapped ? 'Laju Endap Darah' : mapped.name,
      loinc: mapped.loinc ?? '30341-2',
      value: cleanVal,
      unit: mapped.entry?.targetUnit ?? 'mm/jam',
      resultStatus: 'F',
      valueType: isNumeric ? 'numeric' : 'qualitative',
      completedAt: measuredAt,
      unmapped: false,
    };
    const isQc = /^QC/i.test(sampleId) || /\bQC\b|CONTROL/i.test(sampleId);
    return {
      instrumentId: instrument.id,
      instrumentName: instrument.name,
      driver: 'caretium-xca30',
      protocol: 'ASCII-STREAM',
      receivedAt: new Date().toISOString(),
      sampleId: sampleId || 'UNKNOWN',
      sampleType: 'WHOLE_BLOOD',
      isQc,
      items: [item],
      comments: [],
      deviceMetadata: meta,
    };
  };

  // Mode 1: Single-line positional Caretium XC-A30 records wrapped in "XC begin" ... "XC end"
  // Real hardware examples:
  //   Empty barcode slot (20-space gap): "3  1                      37  0.0"  -> Hole=3, Seq/ID=1, ESR=37, Extra=0.0
  //   With barcode (5 tokens):           "3  1  LK-261217-0001  37  0.0"      -> Hole=3, Seq=1, ID=LK-261217-0001, ESR=37, Extra=0.0
  //   Compact 4-token (no extra col):    "06 001 000000000000000001 37"      -> Hole=06, Seq=001, ID=001, ESR=37
  const positionalResults: NormalizedLabMessage[] = [];
  for (const line of lines) {
    if (/^XC\s*(?:begin|end)$/i.test(line)) continue;
    const strippedLine = line.replace(/\s*(?:mm\/1?h|mm\/jam)\s*$/i, '');
    const parts = strippedLine.split(/[\s,;|\t]+/).filter(Boolean);
    if (parts.length < 4 || !/^\d{1,2}$/.test(parts[0]) || !/^\d{1,4}$/.test(parts[1])) {
      continue;
    }

    const holeNo = parts[0];
    const seqNo = parts[1];
    let rawId: string;
    let esrVal: string;
    let extraCol: string | undefined;

    if (parts.length >= 5 && /^\d+(?:[.,]\d+)?$/.test(parts[3])) {
      // 5-column format: Hole Seq Barcode ESR Extra
      rawId = parts[2];
      esrVal = parts[3];
      extraCol = parts[4];
    } else if (
      parts.length === 4 &&
      /^\d{1,2}\s+\d{1,4}\s{6,}\d+(?:[.,]\d+)?\s+\d+(?:[.,]\d+)?$/.test(strippedLine)
    ) {
      // 4-token live Caretium XC-A30 format where the 20-char Barcode slot is blank spaces:
      // "3  1                      37  0.0" -> Sample ID falls back to Seq No. ("1"), ESR is "37"
      rawId = seqNo;
      esrVal = parts[2];
      extraCol = parts[3];
    } else if (/^\d+(?:[.,]\d+)?$/.test(parts[3])) {
      // Compact 4-column format: Hole Seq Barcode ESR
      rawId = parts[2];
      esrVal = parts[3];
    } else {
      continue;
    }

    // Trim excessive leading zeros on 18-digit padded IDs ("000000000000000001" -> "001") while preserving short IDs
    let normalizedId = rawId;
    if (/^0{6,}\d+$/.test(rawId)) {
      const num = String(Number(rawId));
      normalizedId = num.padStart(3, '0');
    }
    const meta: Record<string, string> = { holeNo, seqNo };
    if (rawId !== normalizedId) meta.rawSampleId = rawId;
    if (extraCol !== undefined) meta.extraField = extraCol;
    positionalResults.push(buildMsg(normalizedId, esrVal, meta));
  }
  if (positionalResults.length > 0) {
    return positionalResults;
  }

  // Mode 2: Multi-line labeled / print-block ESR output
  let sampleId = 'UNKNOWN';
  let esrVal: string | undefined;
  let measuredAt: string | undefined;
  const meta: Record<string, string> = {};

  for (const line of lines) {
    const sidMatch = line.match(/^(?:Sample\s*ID|ID|NO\.?|Seq\.?|Barcode)\s*[:=#]?\s*([A-Za-z0-9_.-]+)/i);
    if (sidMatch) {
      sampleId = sidMatch[1].trim();
      continue;
    }
    const holeMatch = line.match(/^(?:Hole|Pos(?:ition)?|Ch(?:annel)?)\s*[:=#]?\s*(\d{1,2})/i);
    if (holeMatch) {
      meta.holeNo = holeMatch[1];
      continue;
    }
    const dateMatch = line.match(/(\d{4}[-/]\d{2}[-/]\d{2}(?:\s+\d{2}:\d{2}(?::\d{2})?)?)/);
    if (dateMatch && !measuredAt) {
      measuredAt = dateMatch[1];
    }
    const esrMatch = line.match(/^(?:ESR|LED|Westergren|Result|Value)\s*[:=]?\s*([<>]?\s*\d+(?:[.,]\d+)?)/i);
    if (esrMatch) {
      esrVal = esrMatch[1].replace(/\s+/g, '');
    }
  }

  if (esrVal) {
    if (measuredAt) meta.measuredAt = measuredAt;
    return [buildMsg(sampleId, esrVal, meta, measuredAt)];
  }

  return [];
}
