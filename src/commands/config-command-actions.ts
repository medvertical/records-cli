import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import {
  loadConfig,
  redactConfigForDisplay,
  resolveOptions,
  sanitizeConfig,
  writeConfigFile,
} from '../config.js';
import { CLIError } from '../errors.js';
import { OutputFormatter, exitAfterStdoutFlush } from '../output.js';
import { ExitCode, type GlobalOptions, type RecordsConfig } from '../types.js';

const CONFIG_FILENAME = '.recordsrc';
const VALID_KEYS = ['apiUrl', 'outputFormat', 'authToken', 'timeout', 'retryAttempts'] as const;
type ConfigKey = typeof VALID_KEYS[number];

const DEFAULT_CONFIG: RecordsConfig = {
  apiUrl: 'http://localhost:3000/api',
  outputFormat: 'human',
  timeout: 30000,
  retryAttempts: 3,
};

interface ConfigPathOptions {
  global?: boolean;
}

interface ConfigInitOptions extends ConfigPathOptions {
  defaults?: boolean;
  reset?: boolean;
}

function runConfigAction(
  command: Command,
  action: (out: OutputFormatter, options: GlobalOptions) => void,
): void {
  const options = resolveOptions(command.optsWithGlobals());
  const out = new OutputFormatter(options);
  let exitCode: number = ExitCode.PASS;
  try {
    action(out, options);
  } catch (error) {
    exitCode = out.printError(error);
  }
  exitAfterStdoutFlush(exitCode);
}

function getConfigKey(value: string): ConfigKey {
  if (VALID_KEYS.includes(value as ConfigKey)) return value as ConfigKey;
  throw CLIError.invalidInput(`Unknown config key: ${value}`, `Valid keys: ${VALID_KEYS.join(', ')}`);
}

function getConfigPath(options: ConfigPathOptions): string {
  return join(options.global ? homedir() : process.cwd(), CONFIG_FILENAME);
}

function loadConfigAtPath(configPath: string): RecordsConfig {
  if (!existsSync(configPath)) return {};
  try {
    return sanitizeConfig(JSON.parse(readFileSync(configPath, 'utf-8')));
  } catch {
    return {};
  }
}

function parseConfigValue(key: ConfigKey, value: string): RecordsConfig[ConfigKey] {
  if (value === 'null') return null;
  if (key === 'timeout' || key === 'retryAttempts') {
    const parsed = Number(value);
    const minimum = key === 'timeout' ? 1 : 0;
    if (!Number.isSafeInteger(parsed) || parsed < minimum) {
      throw CLIError.invalidInput(`${key} must be an integer greater than or equal to ${minimum}.`);
    }
    return parsed;
  }
  if (key === 'outputFormat' && value !== 'human' && value !== 'json' && value !== 'quiet') {
    throw CLIError.invalidInput('outputFormat must be human, json, or quiet.');
  }
  return value;
}

function printAllConfig(out: OutputFormatter, options: GlobalOptions, config: RecordsConfig): void {
  if (options.json) {
    out.printResult(redactConfigForDisplay(config));
    return;
  }
  out.printHuman('');
  out.printHuman('Records CLI Configuration');
  out.printDivider(40);
  for (const key of VALID_KEYS) {
    const value = config[key];
    const display = key === 'authToken' && value ? '****' : String(value ?? '(not set)');
    out.printHuman(`  ${key}: ${display}`);
  }
  out.printHuman('');
}

export function handleConfigGet(keyArgument: string | undefined, command: Command): void {
  runConfigAction(command, (out, options) => {
    const config = loadConfig();
    if (!keyArgument) {
      printAllConfig(out, options, config);
      return;
    }
    const key = getConfigKey(keyArgument);
    const value = key === 'authToken' ? (config.authToken ? 'configured' : undefined) : config[key];
    if (options.json) out.printResult({ key, value });
    else console.log(value ?? '');
  });
}

export function handleConfigSet(
  keyArgument: string,
  valueArgument: string,
  commandOptions: ConfigPathOptions,
  command: Command,
): void {
  runConfigAction(command, (out, options) => {
    const key = getConfigKey(keyArgument);
    const value = parseConfigValue(key, valueArgument);
    const configPath = getConfigPath(commandOptions);
    const config = loadConfigAtPath(configPath);
    if (value === null) delete config[key];
    else (config as Record<string, unknown>)[key] = value;
    writeConfigFile(configPath, config);
    const displayValue = key === 'authToken' && value ? 'configured' : value;
    if (options.json) out.printResult({ success: true, key, value: displayValue, path: configPath });
    else out.printHuman(`Set ${key} = ${key === 'authToken' ? '****' : valueArgument} in ${configPath}`);
  });
}

function writeInitializedConfig(
  out: OutputFormatter,
  options: GlobalOptions,
  configPath: string,
  commandOptions: ConfigInitOptions,
): void {
  if (commandOptions.defaults) {
    writeConfigFile(configPath, DEFAULT_CONFIG);
    if (options.json) out.printResult({ success: true, path: configPath, defaults: true });
    else out.printStatus('\u2713', `Default config saved to ${configPath}`);
    return;
  }
  const authToken = options.authToken;
  if (!authToken?.startsWith('records_')) {
    throw CLIError.invalidInput(
      'A workspace-issued Records API key is required.',
      'Create a key in Records workspace settings, then set RECORDS_AUTH_TOKEN.',
    );
  }
  writeConfigFile(configPath, {
    apiUrl: options.apiUrl,
    authToken,
    outputFormat: 'human',
    timeout: 30000,
  });
  if (options.json) {
    out.printResult({ success: true, path: configPath, apiUrl: options.apiUrl, keyPrefix: authToken.slice(0, 16) });
    return;
  }
  out.printHuman('');
  out.printStatus('\u2713', `Workspace API key configured (${authToken.slice(0, 16)}…)`);
  out.printStatus('\u2713', `Config saved to ${configPath}`);
  out.printHuman('');
  out.printHuman('  You can now validate files with full multi-aspect analysis:');
  out.printHuman('    records validate-file patient.json');
  out.printHuman('');
}

export function handleConfigInit(commandOptions: ConfigInitOptions, command: Command): void {
  runConfigAction(command, (out, options) => {
    const configPath = getConfigPath(commandOptions);
    if (existsSync(configPath) && !commandOptions.reset && !commandOptions.defaults) {
      throw CLIError.invalidInput(
        `Config already exists: ${configPath}`,
        'Set RECORDS_AUTH_TOKEN and use `records config init --reset` to replace the workspace key.',
      );
    }
    writeInitializedConfig(out, options, configPath, commandOptions);
  });
}
