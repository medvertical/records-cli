import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { ValidationRunsResponse, ValidationRunResponse } from '../types.js';
import { CLIError } from '../errors.js';

export function registerRunCommand(program: Command): void {
  const run = program
    .command('run')
    .description('Validation run management');

  run
    .command('list')
    .description('List validation runs for a server')
    .option('--server-id <id>', 'Server ID', parseInt)
    .option('--environment <env>', 'Filter by environment (overrides global -e)')
    .option('--status <status>', 'Filter by status (completed/running/failed)')
    .option('--limit <n>', 'Number of runs to show (default: 20)', parseInt)
    .action(async (opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      const serverId = opts.serverId ?? options.serverId;
      // Command-level `--environment` overrides the global flag. PRD §5.3
      // explicitly lists both at command level and globally.
      const environment = opts.environment ?? options.environment;

      try {
        const result = await client.get<ValidationRunsResponse>('/api/validation/runs', {
          serverId,
          environment,
          limit: opts.limit ?? 20,
        });

        const runs = opts.status
          ? result.runs.filter(r => r.status === opts.status)
          : result.runs;

        if (options.json) {
          out.printResult({ success: true, runs, total: result.total });
          process.exit(ExitCode.PASS);
        }

        if (runs.length === 0) {
          out.printHuman('No validation runs found.');
          process.exit(ExitCode.PASS);
        }

        out.printHuman('');
        out.printHuman(`Validation Runs${serverId ? ` \u2014 Server ID: ${serverId}` : ''}`);
        out.printDivider(60);

        const headers = ['ID', 'Environment', 'Status', 'Score', 'Errors', 'Date'];
        const rows = runs.map(r => {
          const scoreStr = r.overallScore != null ? `${r.overallScore}%` : '-';
          const statusStr = r.status === 'completed'
            ? (r.errorCount === 0 ? '\u2705 PASS' : (r.overallScore ?? 0) >= 70 ? '\u26A0\uFE0F WARN' : '\u274C FAIL')
            : r.status;
          const date = r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : '-';
          return [String(r.id), r.environment, statusStr, scoreStr, String(r.errorCount ?? 0), date];
        });

        out.printTable(headers, rows);
        out.printDivider(60);
        out.printHuman(`  Showing ${runs.length} of ${result.total} runs`);
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  run
    .command('show')
    .description('Show details for a specific validation run')
    .argument('<run-id>', 'Validation run ID', parseInt)
    .option('--issues', 'Include top issues in output')
    .option('--issues-limit <n>', 'Number of issues to show (default: 10)', parseInt)
    .action(async (runIdArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      if (!runIdArg || isNaN(runIdArg)) {
        const exitCode = out.printError(CLIError.invalidInput('Run ID required.', 'Usage: records run show <run-id>'));
        process.exit(exitCode);
      }

      try {
        const result = await client.get<ValidationRunResponse>(`/api/validation/runs/${runIdArg}`);
        const r = result.run;

        if (options.json) {
          out.printResult(result);
          process.exit(ExitCode.PASS);
        }

        out.printHuman('');
        out.printHuman(`Validation Run #${r.id}`);
        out.printDivider();
        out.printKeyValue([
          ['Server ID', r.serverId],
          ['Environment', r.environment],
          ['Status', r.status],
          ['Created', r.createdAt],
          ['Completed', r.completedAt ?? '-'],
          ['Score', r.overallScore != null ? `${r.overallScore}%` : '-'],
          ['Errors', r.errorCount ?? 0],
          ['Warnings', r.warningCount ?? 0],
          ['Info', r.infoCount ?? 0],
          ['Resources', r.totalResources ?? '-'],
          ['Baseline', r.isBaseline ? `Yes (ID: ${r.baselineId})` : 'No'],
        ]);
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
