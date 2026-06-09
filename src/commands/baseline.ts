import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { ValidationRunsResponse, DiffResponse } from '../types.js';
import { CLIError } from '../errors.js';

export function registerBaselineCommand(program: Command): void {
  const baseline = program
    .command('baseline')
    .description('Baseline management');

  baseline
    .command('set')
    .description('Mark a validation run as baseline for its environment')
    .argument('<run-id>', 'Validation run ID', parseInt)
    .option('--environment <env>', 'Override environment label (re-tag run before baseline set)')
    .action(async (runIdArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      if (!runIdArg || isNaN(runIdArg)) {
        const exitCode = out.printError(CLIError.invalidInput('Run ID required.', 'Usage: records baseline set <run-id>'));
        process.exit(exitCode);
      }

      try {
        // PRD §5.3: `--environment` override is a per-command flag, separate
        // from the global `-e/--environment`. Only the command-level flag is
        // forwarded to the backend as an explicit re-tag.
        const body: Record<string, unknown> = {};
        if (opts.environment) {
          body.environment = opts.environment;
        }

        const result = await client.post<{ success: boolean; message?: string }>(
          `/api/validation/runs/${runIdArg}/baseline`,
          Object.keys(body).length > 0 ? body : undefined,
        );

        if (options.json) {
          out.printResult({ ...result, runId: runIdArg });
        } else {
          out.printStatus('\u2705', `Run #${runIdArg} marked as baseline`);
        }

        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  baseline
    .command('compare')
    .description('Compare latest run against baseline (delta view)')
    .option('--server-id <id>', 'Server ID', parseInt)
    .option('--environment <env>', 'Environment filter (overrides global -e)')
    .option('--run <run-id>', 'Compare specific run against baseline', parseInt)
    .action(async (opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      const serverId = opts.serverId ?? options.serverId;
      // Command-level `--environment` overrides the global flag.
      const environment = opts.environment ?? options.environment;

      try {
        let runId = opts.run;

        if (!runId) {
          // Resolve latest run for server/environment
          if (!serverId) {
            const exitCode = out.printError(CLIError.invalidInput(
              'Server ID required for baseline comparison.',
              'Usage: records baseline compare --server-id <id>',
            ));
            process.exit(exitCode);
          }

          const runsResult = await client.get<ValidationRunsResponse>('/api/validation/runs', {
            serverId,
            environment,
            limit: 1,
          });

          if (!runsResult.runs || runsResult.runs.length === 0) {
            const exitCode = out.printError(CLIError.invalidInput(
              'No validation runs found for comparison.',
              'Run a validation first: records validate <server-id> --trigger',
            ));
            process.exit(exitCode);
          }
          runId = runsResult.runs[0].id;
        }

        const result = await client.get<DiffResponse>('/api/validation/diff', { runId });

        if (options.json) {
          out.printResult(result);
          process.exit(result.comparison.scoreDelta < 0 ? ExitCode.FAIL : ExitCode.PASS);
        }

        const comp = result.comparison;
        const deltaSign = comp.scoreDelta >= 0 ? '+' : '';
        const deltaEmoji = comp.scoreDelta >= 0 ? '\u2705' : '\u274C';
        const trend = comp.scoreDelta >= 0 ? 'Improvement' : 'Regression';

        out.printHuman('');
        out.printHuman(`Delta Report`);
        out.printDivider(60);
        out.printKeyValue([
          ['Baseline', `Run #${comp.baselineRun.id} (${comp.baselineRun.createdAt?.slice(0, 10)})  Score: ${comp.baselineRun.overallScore ?? '-'}%`],
          ['Current', `Run #${comp.currentRun.id} (${comp.currentRun.createdAt?.slice(0, 10)})  Score: ${comp.currentRun.overallScore ?? '-'}%`],
          ['Delta', `${deltaSign}${comp.scoreDelta}%  ${deltaEmoji} ${trend}`],
        ], 12);
        out.printDivider(60);
        out.printKeyValue([
          ['New Issues', comp.newIssues],
          ['Resolved', comp.resolvedIssues],
          ['Changed', comp.changedIssues],
        ], 16);
        out.printHuman('');

        // Exit code: 0 = no regression, 1 = regression, 2 = mixed
        if (comp.scoreDelta < 0 || comp.newIssues > 0) {
          process.exit(comp.resolvedIssues > 0 ? ExitCode.WARN : ExitCode.FAIL);
        }
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
