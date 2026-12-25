import type { Command } from 'commander';
import path from 'node:path';
import { boundedRead } from './files.js';
import { reviewMarkdown } from './review.js';
import { compareProjectReports, parseProjectComparison } from '@records-fhir/validation-types/workflows/fsh-project-review';
import { assessProjectReadback, FshProjectSession, ProjectExecutionFailure, type ProjectOptions } from './run.js';
import { saveLocalPacket } from '../../local-packet.js';
import { exitAfterStdoutFlush } from '../../output.js';


interface ProjectFlags {
  sushiEntry: string; packageCache: string; scratchDir?: string; syntheticWorkspace?: boolean; sourcePaths?: boolean;
  output?: string; baseline?: string; readbackDir?: string; timeoutMs: string;
}
export function registerValidateProjectCommand(program: Command): void {
  program.command('validate-project')
    .description('Compile an offline pinned FSH project and validate it locally; metadata-only review')
    .argument('<project>', 'Clean FSH-only input project, read-only')
    .requiredOption('--sushi-entry <file>', 'Isolated installed fsh-sushi/dist/app.js entry')
    .requiredOption('--package-cache <directory>', 'Existing local exact-version FHIR package cache')
    .option('--scratch-dir <directory>', 'Physical Linux tmpfs mount (or base directory with --synthetic-workspace)')
    .option('--synthetic-workspace', 'Use an isolated 0700 OS temp workspace on macOS/Linux (wiped on completion)')
    .option('--source-paths', 'Include relative FSH paths in the local metadata report (no source text)')
    .option('--readback-dir <directory>', 'Transient upstream readback JSON; preserve a separate stage')
    .option('--baseline <file>', 'Prior generated-stage JSON report for an equal-basis multiset comparison')
    .option('--output <prefix>', 'Save new metadata-only .json/.md reports outside the source project')
    .option('--timeout-ms <milliseconds>', 'Development run deadline, 1000..900000 (compiler killed, engine cooperative)', '120000')
    .action(async (project: string, flags: ProjectFlags) => {
      const controller = new AbortController();
      const stop = () => controller.abort();
      process.once('SIGINT', stop); process.once('SIGTERM', stop);
      try {
        const options: ProjectOptions = { project: path.resolve(project), compilerEntry: path.resolve(flags.sushiEntry),
          packageCache: path.resolve(flags.packageCache),
          ...(flags.scratchDir ? { scratchDirectory: path.resolve(flags.scratchDir) } : {}),
          syntheticWorkspace: flags.syntheticWorkspace === true,
          sourcePaths: flags.sourcePaths, timeoutMs: Number(flags.timeoutMs), signal: controller.signal,
          ...(flags.readbackDir ? { readbackDirectory: path.resolve(flags.readbackDir) } : {}) };
        if (flags.output && [options.project, options.packageCache].some(root => path.resolve(flags.output!).startsWith(`${root}${path.sep}`))) {
          throw new Error('Metadata output must remain outside the inputs');
        }
        const baseline = flags.baseline ? parseProjectComparison(JSON.parse((await boundedRead(path.resolve(flags.baseline), 64 * 1024 * 1024)).toString('utf8'))) : undefined;
        const session = new FshProjectSession();
        const reports = await session.run(options);
        session.clear();
        const comparisons = { ...(baseline ? { beforeAfter: compareProjectReports(baseline, reports[0]) } : {}),
          ...(reports[1] ? { readback: assessProjectReadback(reports[0], reports[1]) } : {}) };
        for (const report of reports) {
          if (flags.output) saveLocalPacket(`${path.resolve(flags.output)}.${report.stage}`,
            JSON.stringify({ ...report, comparisons }, null, 2) + '\n', reviewMarkdown(report));
        }
        process.stdout.write(JSON.stringify({ reports, comparisons }, null, 2) + '\n');
        const exitCode = reports.some(report => report.status === 'findings') ? 1
          : reports.some(report => report.status !== 'checks-completed') || comparisons.beforeAfter?.status === 'not-comparable' ? 2 : 0;
        exitAfterStdoutFlush(exitCode);
      } catch (error) {
        if (error instanceof ProjectExecutionFailure) process.stderr.write(JSON.stringify(error.receipt) + '\n');
        process.stderr.write('FSH project refused or failed. Check pinned packages, clean inputs, tmpfs scratch, compiler and deadline. No raw diagnostics were saved.\n');
        exitAfterStdoutFlush(3);
      } finally {
        process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
      }
    });
}
