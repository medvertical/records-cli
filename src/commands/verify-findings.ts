import { resolve } from 'node:path';
import { InvalidArgumentError, type Command } from 'commander';
import { RecordsClient } from '../client.js';
import { resolveOptions } from '../config.js';
import { CLIError } from '../errors.js';
import { writePrivateFile } from '../local-packet.js';
import { OutputFormatter } from '../output.js';
import { readGitHubFindingManifest, verifyGitHubFindings } from '../verify-findings.js';

export function registerVerifyFindingsCommand(program: Command): void {
  program.command('verify-findings')
    .description('Verify GitHub-linked finding groups against a later Records run (read-only)')
    .requiredOption('--manifest <path>', 'GitHub issue/finding manifest JSON')
    .requiredOption('--run-id <id>', 'Later verification run ID', value => {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id <= 0) throw new InvalidArgumentError('Expected a positive integer.');
      return id;
    })
    .option('--output <path>', 'Save verification evidence JSON')
    .action(async (commandOptions, cmd) => {
      const globalOptions = resolveOptions(cmd.optsWithGlobals());
      const out = new OutputFormatter(globalOptions);
      try {
        if (!globalOptions.authToken?.startsWith('records_')) {
          throw CLIError.invalidInput('verify-findings requires a tenant-bound agent-tools or release-check API key.', 'Set RECORDS_AUTH_TOKEN.');
        }
        const manifest = readGitHubFindingManifest(resolve(commandOptions.manifest));
        const result = await verifyGitHubFindings(new RecordsClient(globalOptions), manifest, commandOptions.runId);
        if (commandOptions.output) {
          writePrivateFile(resolve(commandOptions.output), JSON.stringify(result, null, 2) + '\n');
        }
        if (globalOptions.json) out.printResult(result);
        else {
          for (const issue of result.issues) out.printHuman(`${issue.status}: ${issue.url}`);
          out.printHuman(`Verification run ${result.verificationRunId}. GitHub issues and Records triage were not changed.`);
        }
        process.exitCode = result.exitCode;
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
