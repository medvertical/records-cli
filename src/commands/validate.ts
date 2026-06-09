import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter, statusEmoji } from '../output.js';
import { ExitCode } from '../types.js';
import type { ExitCodeValue, ValidationRunsResponse, ValidationRunResponse, CreateRunResponse, ThresholdResult, ReproducibilityResponse } from '../types.js';
import { CLIError } from '../errors.js';

export function registerValidateCommand(program: Command): void {
  program
    .command('validate')
    .description('Check latest validation run result against thresholds, or trigger a new run')
    .argument('<server-id>', 'FHIR server ID', parseInt)
    .option('--trigger', 'Trigger a new validation run (default: check latest)')
    .option('--run <run-id>', 'Check specific run instead of latest', parseInt)
    .option('--wait', 'Wait for triggered validation to complete')
    .option('--wait-timeout <seconds>', 'Max wait time for --trigger --wait (default: 300)', parseInt)
    .option('--resource-types <types>', 'Comma-separated resource types to validate (with --trigger)')
    .action(async (serverIdArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);
      const serverId = serverIdArg || options.serverId;

      if (!serverId || isNaN(serverId)) {
        const exitCode = out.printError(CLIError.invalidInput(
          'Server ID required.',
          'Usage: records validate <server-id> [--environment=prod]',
        ));
        process.exit(exitCode);
      }

      try {
        let runId: number;

        if (opts.trigger) {
          // Trigger a new validation run
          const body: Record<string, unknown> = {
            serverId,
            environment: options.environment,
          };
          if (opts.resourceTypes) {
            body.resourceTypes = opts.resourceTypes.split(',').map((t: string) => t.trim());
          }

          const createResult = await client.post<CreateRunResponse>('/api/validation/runs', body);
          runId = createResult.run.id;

          if (!options.json && !options.quiet) {
            out.printHuman(`Triggered validation run #${runId} (queue position: ${createResult.queue.position})`);
          }

          if (opts.wait) {
            const maxWait = (opts.waitTimeout ?? 300) * 1000;
            const pollInterval = createResult.pollIntervalMs || 3000;
            const startTime = Date.now();

            while (Date.now() - startTime < maxWait) {
              await new Promise(resolve => setTimeout(resolve, pollInterval));
              const runResult = await client.get<ValidationRunResponse>(`/api/validation/runs/${runId}`);

              if (runResult.run.status === 'completed' || runResult.run.status === 'failed') {
                break;
              }

              if (!options.quiet && !options.json) {
                process.stderr.write('.');
              }
            }
            if (!options.quiet && !options.json) {
              console.error('');
            }
          } else {
            // Don't wait — just report the run was triggered
            if (options.json) {
              out.printResult({
                success: true,
                message: 'Validation run triggered',
                runId,
                queue: createResult.queue,
              });
            }
            process.exit(ExitCode.PASS);
          }
        } else if (opts.run) {
          runId = opts.run;
        } else {
          // Get latest run
          const runsResult = await client.get<ValidationRunsResponse>('/api/validation/runs', {
            serverId,
            environment: options.environment,
            limit: 1,
          });

          if (!runsResult.runs || runsResult.runs.length === 0) {
            const exitCode = out.printError(CLIError.invalidInput(
              `No validation run found for server ${serverId} in ${options.environment}`,
              'Run: records validate <server-id> --trigger',
            ));
            process.exit(exitCode);
          }
          runId = runsResult.runs[0].id;
        }

        // Get run details
        const runResult = await client.get<ValidationRunResponse>(`/api/validation/runs/${runId}`);
        const run = runResult.run;

        // PRD §5.3: validate JSON output includes a `reproducibility` block
        // and server name. Fetch both in parallel; if the reproducibility
        // endpoint is unavailable we fall back gracefully rather than
        // breaking the exit-code contract.
        const reproducibilityResult = await client
          .get<ReproducibilityResponse>(`/api/validation/runs/${runId}/reproducibility`)
          .catch(() => null);
        const serverName = reproducibilityResult?.serverName ?? run.serverName ?? null;

        // Evaluate thresholds
        const thresholds = await client.get<ThresholdResult>('/api/validation/runs/thresholds', {
          serverId,
          environment: options.environment,
        }).catch(() => null);

        // Determine exit code from run data
        const score = run.overallScore ?? 0;
        const errorCount = run.errorCount ?? 0;
        let exitCode: ExitCodeValue = ExitCode.PASS;
        let status = 'PASS';
        const violations: string[] = [];

        if (thresholds && 'passThreshold' in thresholds) {
          // Use threshold data if available
          const t = thresholds as unknown as { passThreshold: number; warnThreshold: number; maxErrors?: number | null; maxWarnings?: number | null };
          if (score < t.warnThreshold || (t.maxErrors != null && errorCount > t.maxErrors)) {
            exitCode = ExitCode.FAIL;
            status = 'FAIL';
          } else if (score < t.passThreshold) {
            exitCode = ExitCode.WARN;
            status = 'WARN';
          }

          if (score < t.passThreshold) violations.push(`Score ${score}% below pass threshold ${t.passThreshold}%`);
          if (t.maxErrors != null && errorCount > t.maxErrors) violations.push(`${errorCount} errors exceed max error limit of ${t.maxErrors}`);
        } else {
          // Fallback: simple score-based evaluation
          if (score < 70) { exitCode = ExitCode.FAIL; status = 'FAIL'; }
          else if (score < 90) { exitCode = ExitCode.WARN; status = 'WARN'; }
        }

        if (options.json) {
          const repro = reproducibilityResult?.reproducibility;
          out.printResult({
            success: true,
            server: serverName,
            serverId,
            environment: options.environment,
            runId: run.id,
            runCreatedAt: run.createdAt,
            status,
            exitCode,
            score,
            metrics: {
              overallScore: score,
              errorCount,
              warningCount: run.warningCount ?? 0,
              infoCount: run.infoCount ?? 0,
            },
            violations,
            // PRD §5.3: reproducibility contract in CLI JSON output.
            // Shape mirrors the platform's Reproducibility Contract
            // (camelCase here for CLI-friendly consumption; the underlying
            // Evidence Report uses snake_case per PRD §1.5 spec).
            reproducibility: repro
              ? {
                  validatorTool: repro.validator_tool ?? null,
                  validatorVersion: repro.validator_version ?? null,
                  igPackages: repro.ig_packages ?? [],
                  terminologyMode: repro.terminology_source ?? null,
                  terminologySource: repro.terminology_source ?? null,
                  terminologyVersion: repro.terminology_version ?? null,
                  thresholdsApplied: repro.thresholds_applied ?? null,
                  piqiRulepackVersion: repro.piqi_rulepack_version ?? null,
                }
              : null,
            summary: `Validation ${status.toLowerCase()} with score ${score}%`,
          });
        } else {
          const emoji = statusEmoji(exitCode);
          out.printHuman('');
          out.printStatus(emoji, `Records Validation Result: ${status}`);
          out.printDivider();
          out.printKeyValue([
            ['Server', serverName ? `${serverName} (ID: ${serverId})` : `ID: ${serverId}`],
            ['Environment', options.environment],
            ['Run ID', run.id],
            ['Run Date', run.createdAt],
          ]);
          out.printDivider();
          out.printKeyValue([
            ['Score', `${score}%`],
            ['Errors', run.errorCount ?? 0],
            ['Warnings', run.warningCount ?? 0],
            ['Info', run.infoCount ?? 0],
          ]);

          if (violations.length > 0) {
            out.printDivider();
            out.printHuman('  Threshold Violations:');
            for (const v of violations) {
              out.printHuman(`    \u2022 ${v}`);
            }
          }

          out.printDivider();
          out.printKeyValue([['Exit Code', exitCode]]);
          out.printHuman('');
        }

        process.exit(exitCode);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
