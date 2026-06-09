export const ExitCode = {
  PASS: 0,
  FAIL: 1,
  WARN: 2,
  ERROR: 3,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export interface GlobalOptions {
  apiUrl: string;
  serverId?: number;
  environment: string;
  json: boolean;
  quiet: boolean;
  verbose: boolean;
  noColor: boolean;
  timeout: number;
  authToken?: string;
  /**
   * Max retry count for transient failures (network errors, 502/503/504).
   * PRD §5.5 — configurable via `retryAttempts` in `.recordsrc` or the
   * `RECORDS_RETRY_ATTEMPTS` env var. Default: 3.
   */
  retryAttempts: number;
}

export interface RecordsConfig {
  apiUrl?: string;
  defaultServerId?: number;
  defaultEnvironment?: string;
  outputFormat?: 'human' | 'json' | 'quiet';
  authToken?: string | null;
  timeout?: number;
  /** Max retry count for transient failures (PRD §5.5) */
  retryAttempts?: number;
}

// API Response Types

export interface HealthResponse {
  status: string;
  timestamp?: string;
  uptime?: number;
  version?: string;
}

export interface ReadinessResponse {
  status: string;
  checks: Record<string, { status: string; message?: string }>;
}

export interface Server {
  id: number;
  name: string;
  url: string;
  authType?: string;
  fhirVersion?: string;
  isActive?: boolean;
  lastConnectionSuccess?: string | null;
  createdAt?: string;
}

export interface ServersResponse {
  servers: Server[];
  activeServer?: Server | null;
}

export interface ValidationRun {
  id: number;
  serverId: number;
  environment: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  totalResources?: number;
  validResources?: number;
  errorCount?: number;
  warningCount?: number;
  infoCount?: number;
  overallScore?: number;
  baselineId?: number | null;
  isBaseline?: boolean;
  serverName?: string | null;
}

export interface ReproducibilityContract {
  validator_tool?: string;
  validator_version?: string;
  validator_config?: Record<string, unknown>;
  ig_packages?: Array<{ packageId: string; version: string }>;
  terminology_source?: string;
  terminology_version?: string;
  environment_label?: string;
  dataset_scope_id?: string | number | null;
  run_timestamp?: string;
  thresholds_applied?: Record<string, unknown>;
  piqi_rulepack_version?: string;
  report_content_hash?: string;
}

export interface ReproducibilityResponse {
  success: boolean;
  runId: number;
  serverId: number;
  serverName: string | null;
  reproducibility: ReproducibilityContract;
}

export interface ValidationRunsResponse {
  success: boolean;
  runs: ValidationRun[];
  total: number;
}

export interface ValidationRunResponse {
  success: boolean;
  run: ValidationRun;
}

export interface CreateRunResponse {
  success: boolean;
  run: ValidationRun;
  queue: { position: number; isImmediate: boolean };
  statusUrl: string;
  pollIntervalMs: number;
}

export interface ThresholdResult {
  status: 'pass' | 'warn' | 'fail';
  score: number;
  violations: Array<{ message: string }>;
  summary: string;
  thresholdUsed?: {
    passThreshold: number;
    warnThreshold: number;
    maxErrors: number | null;
    maxWarnings: number | null;
  };
}

export interface DiffResponse {
  success: boolean;
  comparison: {
    baselineRun: ValidationRun;
    currentRun: ValidationRun;
    scoreDelta: number;
    newIssues: number;
    resolvedIssues: number;
    changedIssues: number;
  };
  summaryText: string;
}

export interface ProfilePackage {
  packageId: string;
  version: string;
  name?: string;
  profiles?: number;
}

export interface ExportResponse {
  meta: {
    exportedAt: string;
    version: string;
  };
  filters: Record<string, unknown>;
  issues: unknown[];
  resourceSummaries: unknown[];
  summary: Record<string, unknown>;
}

export interface ConnectivityStatusResponse {
  mode: string;
  healthyServers: number;
  totalServers: number;
  servers?: Array<{
    name: string;
    status: string;
    responseTime?: number;
  }>;
}
