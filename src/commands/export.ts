/**
 * `records export <run-id|latest>` — CLI PRD §5.3
 *
 * Generates an Evidence Report for a validation run and writes it to a
 * file or stdout. Supports JSON, PDF and CSV formats per PRD spec, with
 * optional `--redact-ids` for external sharing (PRD §1.5 redaction note).
 *
 * Flow:
 *   1. Resolve runId (numeric or `latest`)
 *   2. POST /api/validation/runs/:id/evidence-report with format + redactIds
 *   3. Follow downloadUrl → GET /api/validation/runs/evidence-reports/:id/download
 *      - JSON: parse and pretty-print (or write through)
 *      - PDF/CSV: fetch as binary, write to file or base64 to stdout
 *   4. Exit with PASS / ERROR
 */

import type { Command } from 'commander';
import { writeFileSync } from 'node:fs';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { ValidationRunsResponse } from '../types.js';
import { CLIError } from '../errors.js';

type ExportFormat = 'json' | 'pdf' | 'csv';

interface EvidenceReportResponse {
  success: boolean;
  reportId: string;
  reportType: string;
  downloadUrl: string;
}

const VALID_FORMATS: readonly ExportFormat[] = ['json', 'pdf', 'csv'];

export function registerExportCommand(program: Command): void {
  program
    .command('export')
    .description('Export a validation run as an evidence report (PRD §5.3)')
    .argument('<run-id>', 'Validation run ID or "latest"')
    .option(
      '--format <format>',
      'Export format: json (default), csv, pdf',
      'json',
    )
    .option('--output <path>', 'Output file path (default: stdout for json/csv)')
    .option('--include-messages', 'Include full validation messages')
    .option(
      '--no-redact-ids',
      'Keep raw resource IDs in the report (default: redact for external-share safety, E-6).',
    )
    .option(
      '--redact-ids',
      '[deprecated] Redaction is the default. Pass --no-redact-ids to opt out.',
    )
    .option(
      '--server-id <id>',
      'Server ID (required when using "latest")',
      parseInt,
    )
    .option(
      '--environment <env>',
      'Environment filter used with "latest" (overrides global -e)',
    )
    .action(async (runIdArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const format = (opts.format ?? 'json').toLowerCase() as ExportFormat;
        if (!VALID_FORMATS.includes(format)) {
          const exitCode = out.printError(
            CLIError.invalidInput(
              `Invalid format: ${opts.format}`,
              `Valid formats: ${VALID_FORMATS.join(', ')}`,
            ),
          );
          process.exit(exitCode);
        }

        // Preflight: binary formats (pdf/csv) require an explicit --output
        // because writing binary to stdout corrupts terminal pipelines.
        // Checked BEFORE any network call so pipelines fail fast.
        if ((format === 'pdf' || format === 'csv') && !opts.output) {
          const exitCode = out.printError(
            CLIError.invalidInput(
              `--output <path> is required for ${format.toUpperCase()} exports.`,
              `Usage: records export ${runIdArg} --format ${format} --output report.${format}`,
            ),
          );
          process.exit(exitCode);
        }

        // Command-level --environment overrides the global flag
        const environment = opts.environment ?? options.environment;

        // Resolve runId (latest vs numeric)
        let runId: number;
        if (runIdArg === 'latest') {
          const serverId = opts.serverId ?? options.serverId;
          if (!serverId) {
            const exitCode = out.printError(
              CLIError.invalidInput(
                'Server ID required when using "latest".',
                'Usage: records export latest --server-id <id>',
              ),
            );
            process.exit(exitCode);
          }

          const runsResult = await client.get<ValidationRunsResponse>(
            '/api/validation/runs',
            { serverId, environment, limit: 1 },
          );

          if (!runsResult.runs || runsResult.runs.length === 0) {
            const exitCode = out.printError(
              CLIError.invalidInput(
                'No validation runs found.',
                'Run a validation first: records validate <server-id> --trigger',
              ),
            );
            process.exit(exitCode);
          }
          runId = runsResult.runs[0].id;
        } else {
          runId = parseInt(runIdArg, 10);
          if (isNaN(runId)) {
            const exitCode = out.printError(
              CLIError.invalidInput(
                `Invalid run ID: ${runIdArg}`,
                'Usage: records export <run-id|latest>',
              ),
            );
            process.exit(exitCode);
          }
        }

        // Step 1 — generate the Evidence Report via POST. The server
        // stores the report and returns a stable downloadUrl.
        // E-6: Redaction is default-on. Commander's `--no-redact-ids`
        // negates the boolean (opts.redactIds === false → opt out);
        // the legacy `--redact-ids` flag is now a no-op redundant with
        // the default but kept for backwards compatibility.
        const redactIds = opts.redactIds !== false;
        const report = await client.post<EvidenceReportResponse>(
          `/api/validation/runs/${runId}/evidence-report`,
          {
            format,
            redactIds,
          },
        );

        if (!report.success || !report.reportId) {
          const exitCode = out.printError(
            CLIError.invalidInput(
              'Evidence report generation failed.',
              'Check the Records server logs or retry with --verbose',
            ),
          );
          process.exit(exitCode);
        }

        // Step 2 — download rendered content in the requested format.
        const downloadPath = `/api/validation/runs/evidence-reports/${report.reportId}/download`;

        if (format === 'json') {
          // JSON path: fetch as binary but write/print as UTF-8 text so
          // stdout pipelines see pretty-printed JSON rather than a buffer.
          const { buffer, filename } = await client.getBinary(downloadPath, {
            format: 'json',
          });
          const text = buffer.toString('utf-8');

          if (opts.output) {
            writeFileSync(opts.output, text.endsWith('\n') ? text : `${text}\n`, 'utf-8');
            if (!options.quiet) {
              out.printStatus('\u2705', `Exported to ${opts.output}`);
            }
          } else {
            console.log(text);
          }
          if (options.verbose) {
            console.error(`[debug] reportId=${report.reportId} filename=${filename ?? 'n/a'}`);
          }
        } else {
          // PDF/CSV path: binary content. --output presence was verified in
          // the preflight above, so we can write directly.
          const { buffer, filename, contentType } = await client.getBinary(downloadPath, {
            format,
          });

          writeFileSync(opts.output, buffer);
          if (!options.quiet) {
            out.printStatus(
              '\u2705',
              `Exported ${format.toUpperCase()} to ${opts.output}` +
                (redactIds ? ' (redacted)' : ' (unredacted)'),
            );
          }
          if (options.verbose) {
            console.error(
              `[debug] reportId=${report.reportId} size=${buffer.length}B ` +
                `contentType=${contentType} filename=${filename ?? 'n/a'}`,
            );
          }
        }

        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
