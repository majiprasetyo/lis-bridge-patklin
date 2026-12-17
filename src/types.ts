export type DriverType =
  | 'sysmex-xn330'
  | 'diasys-r910'
  | 'sdbiosensor-f200'
  | 'mindray-ua600'
  | 'mindray-bc20s-30s'
  | 'mindray-bs-chem'
  | 'caretium-xca30';

export type TransportType = 'tcp-server' | 'tcp-client' | 'serial';

export interface SerialConfig {
  path: string;
  baudRate: number;
  dataBits?: 7 | 8;
  stopBits?: 1 | 2;
  parity?: 'none' | 'even' | 'odd';
}

export interface InstrumentConfig {
  id: string;
  name: string;
  driver: DriverType;
  enabled: boolean;
  transport: TransportType;
  host?: string;
  port?: number;
  serial?: SerialConfig;
  options?: Record<string, unknown>;
}

export interface GeneralLisTargetConfig {
  apiBaseUrl: string;
  apiKey: string;
  bridgeOperatorEmail?: string;
  /** Register a new control lot automatically from the analyzer's target mean/SD (default true). */
  autoCreateQcMaterial?: boolean;
}

export interface LisConfig {
  mode?: 'base44' | 'mcuhaji' | 'dual' | 'generic-http';
  base44ApiBaseUrl?: string;
  bridgeOperatorEmail?: string;
  mcuHajiResultStatus?: 'Draft' | 'Menunggu Verifikasi Dokter';
  generalLis?: GeneralLisTargetConfig;
  resultEndpointUrl: string;
  orderQueryEndpointUrl: string;
  apiKey: string;
  timeoutMs: number;
  retryIntervalMs: number;
  maxRetries: number;
  forwardQcResults: boolean;
  /** Register a new control lot automatically from the analyzer's target mean/SD (default true). */
  autoCreateQcMaterial?: boolean;
}

export interface WebConfig {
  host: string;
  port: number;
}

export interface AppConfig {
  lis: LisConfig;
  web: WebConfig;
  instruments: InstrumentConfig[];
}

export interface TestMappingEntry {
  lisCode: string;
  lisCodeAliases?: string[];
  channelNo?: string;
  name: string;
  loinc?: string;
  multiplier?: number;
  applyMultiplierIfUnitMatches?: string | string[];
  exactUnitMatch?: boolean;
  targetUnit?: string;
  decimals?: number;
}

export type TestMappingsConfig = Record<string, Record<string, TestMappingEntry>>;

export interface NormalizedResultItem {
  rawCode: string;
  lisCode: string;
  lisCodeAliases?: string[];
  name: string;
  loinc?: string;
  value: string;
  unit?: string;
  referenceRange?: string;
  abnormalFlag?: string;
  resultStatus?: string;
  valueType: 'numeric' | 'qualitative' | 'flag' | 'graphic';
  completedAt?: string;
  operatorId?: string;
  qcTargetMean?: number;
  qcTargetSd?: number;
  unmapped: boolean;
}

export interface NormalizedLabMessage {
  instrumentId: string;
  instrumentName: string;
  driver: DriverType;
  protocol: 'ASTM' | 'HL7-MLLP' | 'ASCII-STREAM';
  receivedAt: string;
  sampleId: string;
  patientId?: string;
  patientName?: string;
  patientDob?: string;
  patientGender?: string;
  sampleType?: string;
  isQc: boolean;
  items: NormalizedResultItem[];
  comments: string[];
  deviceMetadata: Record<string, string>;
  rawLogId?: number;
}

export interface LisOrderInfo {
  sampleId: string;
  numericSampleId?: number;
  patientId?: string;
  patientLastName?: string;
  patientFirstName?: string;
  patientDob?: string; // YYYYMMDD
  patientGender?: 'M' | 'F' | 'U';
  sampleType?: string; // S, U, P, C
  priority?: 'R' | 'S';
  tests: string[]; // Instrument manufacturer/host codes or BS-240 Channel No. (e.g., ["1", "2", "6"])
}

export interface InstrumentRuntimeStatus {
  id: string;
  name: string;
  driver: DriverType;
  transport: TransportType;
  endpoint: string;
  state: 'starting' | 'listening' | 'connected' | 'disconnected' | 'error' | 'disabled';
  lastActivityAt?: string;
  lastError?: string;
  messagesReceived: number;
  activeConnections: number;
}
