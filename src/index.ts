import { Command } from 'commander';
import { registerStatusCommand } from './commands/status.js';
import { registerValidateCommand } from './commands/validate.js';
import { registerValidateFileCommand } from './commands/validate-file.js';
import { registerRunCommand } from './commands/run.js';
import { registerServerCommand } from './commands/server.js';
import { registerBaselineCommand } from './commands/baseline.js';
import { registerProfileCommand } from './commands/profile.js';
import { registerExportCommand } from './commands/export.js';
import { registerConfigCommand } from './commands/config-cmd.js';

export function createProgram(): Command {
  const program = new Command();

  program
    .name('records')
    .description('FHIR validation CLI for local files and Records workflows')
    .version('0.1.1')
    .option('--api-url <url>', 'Records API base URL')
    .option('-s, --server-id <id>', 'Default FHIR server ID', parseInt)
    .option('-e, --environment <env>', 'Environment label (dev/test/staging/prod)')
    .option('-j, --json', 'JSON output (machine-readable)')
    .option('-q, --quiet', 'Suppress non-essential output')
    .option('-v, --verbose', 'Detailed output with debug information')
    .option('--no-color', 'Disable colored output')
    .option('--timeout <ms>', 'HTTP request timeout in milliseconds', parseInt)
    .option('--auth-token <token>', 'Authentication token');

  registerStatusCommand(program);
  registerValidateCommand(program);
  registerValidateFileCommand(program);
  registerRunCommand(program);
  registerServerCommand(program);
  registerBaselineCommand(program);
  registerProfileCommand(program);
  registerExportCommand(program);
  registerConfigCommand(program);

  return program;
}
