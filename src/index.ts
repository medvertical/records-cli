import { Command, InvalidArgumentError } from 'commander';
import { registerStatusCommand } from './commands/status.js';
import { registerValidateFileCommand } from './commands/validate-file.js';
import { registerConfigCommand } from './commands/config-cmd.js';
import { registerReleaseCheckCommand } from './commands/release-check.js';
import { registerVerifyFindingsCommand } from './commands/verify-findings.js';
import { registerExportCorrectionsCommand } from './commands/export-corrections.js';
import { cliVersion } from './version.js';
import { registerIssueProposalCommands } from './commands/issue-proposals.js';
import { registerReviewFindingsCommand } from './commands/review-findings.js';
import { registerProjectCheckCommand } from './commands/project-check.js';
import { registerSynderaiCheckCommand } from './commands/synderai-check.js';
import { registerServeInfernoWrapperCommand } from './commands/serve-inferno-wrapper.js';
import { registerValidateProjectCommand } from './modules/generator-fsh/command.js';

function parseTimeoutMs(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new InvalidArgumentError('Timeout must be a positive integer in milliseconds.');
  }
  return parsed;
}

export function createProgram(): Command {
  const program = new Command();

  program
    .name('records')
    .description('FHIR validation locally or through scoped Records automation APIs')
    .version(cliVersion())
    .option('--api-url <url>', 'Records API base URL')
    .option('-j, --json', 'JSON output (machine-readable)')
    .option('-q, --quiet', 'Suppress non-essential output')
    .option('-v, --verbose', 'Detailed output with debug information')
    .option('--no-color', 'Disable colored output')
    .option('--timeout <ms>', 'HTTP request timeout in milliseconds', parseTimeoutMs)
    .option('--auth-token <token>', 'Deprecated: use RECORDS_AUTH_TOKEN (CLI arguments are process-visible)');

  registerStatusCommand(program);
  registerValidateFileCommand(program);
  registerValidateProjectCommand(program);
  registerConfigCommand(program);
  registerReleaseCheckCommand(program);
  registerVerifyFindingsCommand(program);
  registerExportCorrectionsCommand(program);
  registerIssueProposalCommands(program);
  registerReviewFindingsCommand(program);
  registerProjectCheckCommand(program);
  registerSynderaiCheckCommand(program);
  registerServeInfernoWrapperCommand(program);

  return program;
}
