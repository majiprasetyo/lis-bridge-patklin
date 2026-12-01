import type { DriverType, TestMappingEntry, TestMappingsConfig } from '../types.ts';

export interface ResolvedTestMapping {
  lisCode: string;
  lisCodeAliases?: string[];
  name: string;
  loinc?: string;
  unmapped: boolean;
  entry?: TestMappingEntry;
}

export function resolveTestMapping(
  mappings: TestMappingsConfig,
  driver: DriverType,
  rawCode: string
): ResolvedTestMapping {
  const table = mappings[driver] ?? {};
  const normalized = rawCode.trim().toUpperCase();
  const entry = table[rawCode.trim()] ?? table[normalized];
  if (entry) {
    return {
      lisCode: entry.lisCode,
      lisCodeAliases: entry.lisCodeAliases,
      name: entry.name,
      loinc: entry.loinc,
      unmapped: false,
      entry,
    };
  }
  return {
    lisCode: rawCode.trim(),
    name: rawCode.trim(),
    unmapped: true,
  };
}

export function applyUnitConversion(
  value: string,
  unit: string | undefined,
  entry: TestMappingEntry | undefined
): { value: string; unit?: string } {
  if (!entry?.multiplier || entry.multiplier === 1) {
    return { value, unit: entry?.targetUnit ?? unit };
  }

  // If unit guard is specified (e.g. "10*3/uL"), only multiply when raw unit matches
  if (entry.applyMultiplierIfUnitMatches) {
    const rawUnit = (unit ?? '').trim().toLowerCase();
    const guard = entry.applyMultiplierIfUnitMatches.trim().toLowerCase();
    if (!rawUnit || !rawUnit.includes(guard)) {
      return { value, unit: unit ?? entry.targetUnit };
    }
  }

  const trimmed = value.trim().replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return { value, unit: entry.targetUnit ?? unit };
  }

  const scaled = Number(trimmed) * entry.multiplier;
  const formatted =
    entry.decimals !== undefined ? scaled.toFixed(entry.decimals) : String(Math.round(scaled * 1000) / 1000);
  return {
    value: formatted,
    unit: entry.targetUnit ?? unit,
  };
}

export function classifyValueType(
  rawCode: string,
  value: string
): 'numeric' | 'qualitative' | 'flag' | 'graphic' {
  const upperCode = rawCode.toUpperCase();
  if (
    upperCode.includes('SCAT') ||
    upperCode.includes('HIST') ||
    value.toLowerCase().endsWith('.png') ||
    value.startsWith('PNG&')
  ) {
    return 'graphic';
  }
  if (upperCode.startsWith('ACTION_MESSAGE') || upperCode.startsWith('IP_')) {
    return 'flag';
  }
  const trimmed = value.trim();
  if (/^[<>]?\s*-?\d+([.,]\d+)?$/.test(trimmed)) {
    return 'numeric';
  }
  return 'qualitative';
}
