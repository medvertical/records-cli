export const ExitCode = {
  PASS: 0,
  FAIL: 1,
  WARN: 2,
  ERROR: 3,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export interface GlobalOptions {
  apiUrl: string;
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
