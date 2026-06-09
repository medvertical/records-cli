import { ExitCode, type ExitCodeValue } from './types.js';

export type ErrorCode =
  | 'CONNECTION_ERROR'
  | 'AUTH_ERROR'
  | 'NOT_FOUND'
  | 'TIMEOUT'
  | 'SERVER_ERROR'
  | 'INVALID_INPUT'
  | 'UNKNOWN';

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
      `Cannot connect to Records at ${apiUrl}`,
      `Is the server running? Try: records status --api-url <url>`,
    );
  }

  static timeout(timeoutMs: number, url: string): CLIError {
    return new CLIError(
      'TIMEOUT',
      `Request timed out after ${timeoutMs}ms: ${url}`,
      `Try increasing: --timeout ${timeoutMs * 2}`,
    );
  }

  static fromHttpStatus(status: number, body: string, url: string): CLIError {
    let parsed: { message?: string; error?: string } = {};
    try {
      parsed = JSON.parse(body);
    } catch {
      // ignore
    }
    const serverMessage = parsed.message ?? parsed.error ?? body.slice(0, 200);

    switch (status) {
      case 401:
      case 403:
        return new CLIError(
          'AUTH_ERROR',
          `Authentication failed (${status}): ${serverMessage}`,
          `Check your auth token: records config set authToken <token>`,
        );
      case 404:
        return new CLIError(
          'NOT_FOUND',
          `Not found: ${url}`,
          `Check the resource ID or run: records server list`,
        );
      default:
        if (status >= 500) {
          return new CLIError(
            'SERVER_ERROR',
            `Records server error (${status}): ${serverMessage}`,
            `Check server logs for details.`,
          );
        }
        return new CLIError(
          'UNKNOWN',
          `HTTP ${status}: ${serverMessage}`,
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
