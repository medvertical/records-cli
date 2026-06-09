import type { Command } from 'commander';
import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { resolveOptions, loadConfig, writeConfigFile } from '../config.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { RecordsConfig } from '../types.js';
import { CLIError } from '../errors.js';

const CONFIG_FILENAME = '.recordsrc';

const VALID_KEYS = ['apiUrl', 'defaultServerId', 'defaultEnvironment', 'outputFormat', 'authToken', 'timeout', 'retryAttempts'] as const;
const DEFAULT_CONFIG: RecordsConfig = {
  apiUrl: 'http://localhost:3000/api',
  defaultEnvironment: 'prod',
  outputFormat: 'human',
  timeout: 30000,
  retryAttempts: 3,
};

export function registerConfigCommand(program: Command): void {
  const config = program
    .command('config')
    .description('CLI configuration management');

  config
    .command('get')
    .description('Get configuration value or show all configuration')
    .argument('[key]', 'Configuration key')
    .action(async (keyArg, _opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const out = new OutputFormatter(options);

      try {
        const fileConfig = loadConfig();

        if (keyArg) {
          if (!VALID_KEYS.includes(keyArg as typeof VALID_KEYS[number])) {
            const exitCode = out.printError(CLIError.invalidInput(
              `Unknown config key: ${keyArg}`,
              `Valid keys: ${VALID_KEYS.join(', ')}`,
            ));
            process.exit(exitCode);
          }
          const value = fileConfig[keyArg as keyof RecordsConfig];
          if (options.json) {
            out.printResult({ key: keyArg, value });
          } else {
            console.log(value ?? '');
          }
        } else {
          if (options.json) {
            out.printResult(fileConfig);
          } else {
            out.printHuman('');
            out.printHuman('Records CLI Configuration');
            out.printDivider(40);
            for (const key of VALID_KEYS) {
              const value = fileConfig[key as keyof RecordsConfig];
              const display = key === 'authToken' && value ? '****' : String(value ?? '(not set)');
              out.printHuman(`  ${key}: ${display}`);
            }
            out.printHuman('');
          }
        }

        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  config
    .command('set')
    .description('Set CLI configuration value')
    .argument('<key>', 'Configuration key')
    .argument('<value>', 'Configuration value')
    .option('--global', 'Set in user home directory (~/.recordsrc)')
    .action(async (keyArg, valueArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const out = new OutputFormatter(options);

      try {
        if (!VALID_KEYS.includes(keyArg as typeof VALID_KEYS[number])) {
          const exitCode = out.printError(CLIError.invalidInput(
            `Unknown config key: ${keyArg}`,
            `Valid keys: ${VALID_KEYS.join(', ')}`,
          ));
          process.exit(exitCode);
        }

        const configPath = opts.global
          ? join(homedir(), CONFIG_FILENAME)
          : join(process.cwd(), CONFIG_FILENAME);

        let existing: RecordsConfig = {};
        if (existsSync(configPath)) {
          try {
            existing = JSON.parse(readFileSync(configPath, 'utf-8'));
          } catch {
            // Start fresh if corrupt
          }
        }

        // Parse value to correct type
        let parsedValue: unknown = valueArg;
        if (keyArg === 'defaultServerId' || keyArg === 'timeout' || keyArg === 'retryAttempts') {
          parsedValue = parseInt(valueArg, 10);
        } else if (valueArg === 'null') {
          parsedValue = null;
        }

        (existing as Record<string, unknown>)[keyArg] = parsedValue;

        writeFileSync(configPath, JSON.stringify(existing, null, 2) + '\n', 'utf-8');

        // Secure permissions if authToken is set
        if (keyArg === 'authToken' && parsedValue) {
          try {
            chmodSync(configPath, 0o600);
          } catch {
            // Ignore on Windows
          }
        }

        if (options.json) {
          out.printResult({ success: true, key: keyArg, value: parsedValue, path: configPath });
        } else {
          out.printHuman(`Set ${keyArg} = ${keyArg === 'authToken' ? '****' : valueArg} in ${configPath}`);
        }

        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  config
    .command('init')
    .description('Register a free API key and configure .recordsrc')
    .option('--global', 'Save to home directory (~/.recordsrc)')
    .option('--api-url <url>', 'Records API URL', 'https://records.sheydin.de/api')
    .option('--reset', 'Revoke existing key and provision a new one')
    .option('--defaults', 'Create a local default .recordsrc without registering an API key')
    .action(async (opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const out = new OutputFormatter(options);

      try {
        const configPath = opts.global
          ? join(homedir(), CONFIG_FILENAME)
          : join(process.cwd(), CONFIG_FILENAME);

        if (existsSync(configPath) && !opts.reset && !opts.defaults) {
          process.exit(out.printError(CLIError.invalidInput(
            `Config already exists: ${configPath}`,
            'Use --reset to provision a new key or --defaults to overwrite with local defaults.',
          )));
        }

        if (opts.defaults) {
          writeConfigFile(configPath, DEFAULT_CONFIG);

          if (options.json) {
            out.printResult({ success: true, path: configPath, defaults: true });
          } else {
            out.printStatus('\u2713', `Default config saved to ${configPath}`);
          }

          process.exit(ExitCode.PASS);
        }

        const apiUrl = opts.apiUrl as string;

        // Prompt for email
        const email = await promptLine('Enter your email: ');
        if (!email || !email.includes('@')) {
          process.exit(out.printError(CLIError.invalidInput('A valid email is required.')));
        }

        out.printHuman('');
        out.printHuman(`Registering free API key at ${apiUrl}...`);

        const res = await fetch(`${apiUrl}/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email.trim() }),
        });

        if (!res.ok) {
          const body = await res.json().catch(() => ({})) as Record<string, string>;
          const msg = body.error || `Registration failed (HTTP ${res.status})`;
          process.exit(out.printError(CLIError.serverError(msg, body.hint)));
        }

        const data = await res.json() as { key: string; keyPrefix: string; tier: string; monthlyQuota: number };

        const newConfig: RecordsConfig = {
          apiUrl,
          authToken: data.key,
          outputFormat: 'human',
          timeout: 30000,
        };

        writeConfigFile(configPath, newConfig);

        if (options.json) {
          out.printResult({ success: true, path: configPath, tier: data.tier, quota: data.monthlyQuota });
        } else {
          out.printHuman('');
          out.printStatus('\u2713', `API key provisioned (${data.tier} tier, ${data.monthlyQuota} validations/month)`);
          out.printStatus('\u2713', `Config saved to ${configPath}`);
          out.printHuman('');
          out.printHuman('  You can now validate files with full multi-aspect analysis:');
          out.printHuman('    records validate-file patient.json');
          out.printHuman('');
        }

        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}

/** Simple one-line prompt using readline */
function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });
}
