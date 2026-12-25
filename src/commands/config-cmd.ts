import type { Command } from 'commander';
import { handleConfigGet, handleConfigInit, handleConfigSet } from './config-command-actions.js';

export function registerConfigCommand(program: Command): void {
  const config = program.command('config').description('CLI configuration management');

  config
    .command('get')
    .description('Get configuration value or show all configuration')
    .argument('[key]', 'Configuration key')
    .action((key, _options, command) => handleConfigGet(key, command));

  config
    .command('set')
    .description('Set CLI configuration value')
    .argument('<key>', 'Configuration key')
    .argument('<value>', 'Configuration value')
    .option('--global', 'Set in user home directory (~/.recordsrc)')
    .action(handleConfigSet);

  config
    .command('init')
    .description('Configure a workspace-issued API key in .recordsrc')
    .option('--global', 'Save to home directory (~/.recordsrc)')
    .option('--api-url <url>', 'Records API URL')
    .option('--auth-token <token>', 'Deprecated: use RECORDS_AUTH_TOKEN (CLI arguments are process-visible)')
    .option('--reset', 'Overwrite an existing config file')
    .option('--defaults', 'Create a local default .recordsrc without registering an API key')
    .action(handleConfigInit);
}
