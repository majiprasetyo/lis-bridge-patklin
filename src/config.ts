import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig, TestMappingsConfig } from './types.ts';

function resolveConfigFile(rootDir: string, primaryName: string, exampleName: string): string {
  const primary = path.join(rootDir, 'config', primaryName);
  if (fs.existsSync(primary)) {
    return primary;
  }
  const example = path.join(rootDir, 'config', exampleName);
  if (fs.existsSync(example)) {
    return example;
  }
  throw new Error(`Config file tidak ditemukan: ${primary} atau ${example}`);
}

export function loadAppConfig(rootDir: string = process.cwd()): AppConfig {
  const configPath = process.env.BRIDGE_CONFIG_PATH
    ? path.resolve(process.env.BRIDGE_CONFIG_PATH)
    : resolveConfigFile(rootDir, 'instruments.json', 'instruments.example.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as AppConfig;

  if (
    process.env.LIS_MODE === 'base44' ||
    process.env.LIS_MODE === 'mcuhaji' ||
    process.env.LIS_MODE === 'dual' ||
    process.env.LIS_MODE === 'generic-http'
  ) {
    parsed.lis.mode = process.env.LIS_MODE;
  }
  if (process.env.BASE44_API_BASE_URL) {
    parsed.lis.base44ApiBaseUrl = process.env.BASE44_API_BASE_URL;
  }
  if (process.env.GENERAL_LIS_API_BASE_URL || process.env.GENERAL_LIS_API_KEY) {
    parsed.lis.generalLis = {
      apiBaseUrl: process.env.GENERAL_LIS_API_BASE_URL ?? parsed.lis.generalLis?.apiBaseUrl ?? '',
      apiKey: process.env.GENERAL_LIS_API_KEY ?? parsed.lis.generalLis?.apiKey ?? '',
      bridgeOperatorEmail: parsed.lis.generalLis?.bridgeOperatorEmail ?? parsed.lis.bridgeOperatorEmail,
    };
  }
  if (process.env.LIS_RESULT_URL) {
    parsed.lis.resultEndpointUrl = process.env.LIS_RESULT_URL;
  }
  if (process.env.LIS_ORDER_URL) {
    parsed.lis.orderQueryEndpointUrl = process.env.LIS_ORDER_URL;
  }
  if (process.env.BASE44_TOKEN || process.env.LIS_API_KEY) {
    parsed.lis.apiKey = process.env.BASE44_TOKEN ?? process.env.LIS_API_KEY ?? '';
  }
  if (process.env.WEB_PORT) {
    parsed.web.port = Number(process.env.WEB_PORT);
  }
  return parsed;
}

export function loadTestMappings(rootDir: string = process.cwd()): TestMappingsConfig {
  const mapPath = process.env.BRIDGE_MAPPINGS_PATH
    ? path.resolve(process.env.BRIDGE_MAPPINGS_PATH)
    : resolveConfigFile(rootDir, 'test-mappings.json', 'test-mappings.example.json');
  const raw = fs.readFileSync(mapPath, 'utf8');
  return JSON.parse(raw) as TestMappingsConfig;
}
