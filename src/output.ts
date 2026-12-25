import type { GlobalOptions, ExitCodeValue } from './types.js';
import { ExitCode } from './types.js';
import { CLIError } from './errors.js';

export class OutputFormatter {
  private json: boolean;
  private quiet: boolean;
  private noColor: boolean;

  constructor(options: GlobalOptions) {
    this.json = options.json;
    this.quiet = options.quiet;
    this.noColor = options.noColor;
  }

  printResult(data: unknown): void {
    console.log(JSON.stringify(data, null, 2));
  }

  printHuman(text: string): void {
    if (!this.json && !this.quiet) {
      console.log(text);
    }
  }

  printStatus(emoji: string, message: string): void {
    if (this.json || this.quiet) return;
    console.log(`${emoji} ${message}`);
  }

  printDivider(width = 50): void {
    if (this.json || this.quiet) return;
    console.log('\u2500'.repeat(width));
  }

  printTable(headers: string[], rows: string[][], columnWidths?: number[]): void {
    if (this.json || this.quiet) return;

    const widths = columnWidths ?? headers.map((h, i) => {
      const maxDataWidth = rows.reduce((max, row) => Math.max(max, (row[i] ?? '').length), 0);
      return Math.max(h.length, maxDataWidth) + 2;
    });

    const headerLine = headers.map((h, i) => h.padEnd(widths[i])).join('');
    console.log(headerLine);
    console.log('\u2500'.repeat(headerLine.length));

    for (const row of rows) {
      console.log(row.map((cell, i) => (cell ?? '').padEnd(widths[i])).join(''));
    }
  }

  printKeyValue(pairs: Array<[string, string | number | undefined | null]>, labelWidth = 14): void {
    if (this.json || this.quiet) return;
    for (const [key, value] of pairs) {
      if (value !== undefined && value !== null) {
        console.log(`  ${(key + ':').padEnd(labelWidth)} ${value}`);
      }
    }
  }

  printError(error: unknown): ExitCodeValue {
    if (error instanceof CLIError) {
      if (this.json) {
        console.log(JSON.stringify({
          success: false,
          error: {
            code: error.code,
            message: error.message,
            suggestion: error.suggestion,
          },
          exitCode: error.exitCode,
        }, null, 2));
      } else {
        console.error(`\u274C ${error.message}`);
        if (!this.quiet) {
          console.error(`   ${error.suggestion}`);
        }
      }
      return error.exitCode;
    }

    const message = error instanceof Error ? error.message : String(error);
    if (this.json) {
      console.log(JSON.stringify({
        success: false,
        error: { code: 'UNKNOWN', message },
        exitCode: ExitCode.ERROR,
      }, null, 2));
    } else {
      console.error(`\u274C Error: ${message}`);
    }
    return ExitCode.ERROR;
  }
}

/**
 * Exit only after stdout has drained. A bare process.exit() tears the
 * process down while piped stdout is still buffered, truncating large
 * JSON output at the 64KB pipe buffer. The sentinel write's callback
 * fires after every previously queued chunk reached the OS; exitCode is
 * set first so the status survives even a natural event-loop exit.
 */
export function exitAfterStdoutFlush(code: number): void {
  process.exitCode = code;
  process.stdout.write('', () => process.exit(code));
}

export function statusEmoji(exitCode: ExitCodeValue): string {
  switch (exitCode) {
    case ExitCode.PASS: return '\u2705';
    case ExitCode.WARN: return '\u26A0\uFE0F';
    case ExitCode.FAIL: return '\u274C';
    default: return '\u274C';
  }
}
