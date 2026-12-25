import { ExitCode, type ExitCodeValue } from './types.js';

export type ErrorCode =
  | 'CONNECTION_ERROR'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'SERVER_ERROR'
  | 'INVALID_INPUT'
  | 'UNKNOWN';

function safeEndpoint(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return 'configured Records endpoint';
  }
}

export class CLIError extends Error {
  readonly code: ErrorCode;
  readonly suggestion: string;
  readonly exitCode: ExitCodeValue;

  constructor(code: ErrorCode, message: string, suggestion: string, exitCode: ExitCodeValue = ExitCode.ERROR) {
    super(message);
    this.name = 'CLIError';
    this.code = code;
    this.suggestion = suggestion;
    this.exitCode = exitCode;
  }

  static connectionError(apiUrl: string): CLIError {
    return new CLIError(
      'CONNECTION_ERROR',
      `Cannot connect to Records at ${safeEndpoint(apiUrl)}`,
      `Is the server running? Try: records status --api-url <url>`,
    );
  }

  static timeout(timeoutMs: number, url: string): CLIError {
    return new CLIError(
      'TIMEOUT',
      `Request timed out after ${timeoutMs}ms: ${safeEndpoint(url)}`,
      `Try increasing: --timeout ${timeoutMs * 2}`,
    );
  }

  static fromHttpStatus(status: number, body: string, url: string): CLIError {
    const serverCode = extractSafeServerCode(body);
    const serverCodeSuffix = serverCode ? ` [${serverCode}]` : '';
    switch (status) {
      case 401:
      case 403:
        return new CLIError(
          'AUTH_ERROR',
          `Authentication failed (${status})`,
          'Check the RECORDS_AUTH_TOKEN workspace credential.',
        );
      case 404:
        return new CLIError(
          'NOT_FOUND',
          `Not found: ${safeEndpoint(url)}`,
          `Check the API URL and supported live-validation endpoint.`,
        );
      default:
        if (status >= 500) {
          return new CLIError(
            'SERVER_ERROR',
            `Records server error (${status})`,
            `Check server logs for details.`,
          );
        }
        return new CLIError(
          'UNKNOWN',
          `Records request failed (${status})${serverCodeSuffix}`,
          `Unexpected error. Check Records server status.`,
        );
    }
  }

  static invalidInput(message: string, usage?: string): CLIError {
    return new CLIError(
      'INVALID_INPUT',
      message,
      usage ?? 'Run with --help for usage information.',
    );
  }

  static serverError(message: string, hint?: string): CLIError {
    return new CLIError(
      'SERVER_ERROR',
      message,
      hint ?? 'Check server status or try again later.',
    );
  }
}

function extractSafeServerCode(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed.code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(parsed.code)
      ? parsed.code
      : null;
  } catch {
    return null;
  }
}
