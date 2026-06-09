import { readFileSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import type { RecordsConfig, GlobalOptions } from './types.js';

const CONFIG_FILENAME = '.recordsrc';

const DEFAULTS = {
  apiUrl: 'http://localhost:3000/api',
  defaultEnvironment: 'prod',
  outputFormat: 'human' as const,
  timeout: 30000,
  retryAttempts: 3,
};

function findConfigFile(startDir: string): string | null {
  let dir = startDir;
  while (true) {
    const configPath = join(dir, CONFIG_FILENAME);
    if (existsSync(configPath)) {
      return configPath;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function loadConfigFile(filePath: string): RecordsConfig {
  try {
    const content = readFileSync(filePath, 'utf-8');
    return JSON.parse(content) as RecordsConfig;
  } catch {
    return {};
  }
}

export function loadConfig(): RecordsConfig {
  // Project .recordsrc (cwd -> parent dirs)
  const projectConfig = findConfigFile(process.cwd());
  const projectValues = projectConfig ? loadConfigFile(projectConfig) : {};

  // User ~/.recordsrc
  const userConfigPath = join(homedir(), CONFIG_FILENAME);
  const userValues = existsSync(userConfigPath) ? loadConfigFile(userConfigPath) : {};

  // Merge: project overrides user overrides defaults
  return { ...userValues, ...projectValues };
}

function getEnvConfig(): Partial<RecordsConfig> {
  const config: Partial<RecordsConfig> = {};

  if (process.env.RECORDS_API_URL) config.apiUrl = process.env.RECORDS_API_URL;
  if (process.env.RECORDS_SERVER_ID) config.defaultServerId = parseInt(process.env.RECORDS_SERVER_ID, 10);
  if (process.env.RECORDS_ENVIRONMENT) config.defaultEnvironment = process.env.RECORDS_ENVIRONMENT;
  if (process.env.RECORDS_AUTH_TOKEN) config.authToken = process.env.RECORDS_AUTH_TOKEN;
  if (process.env.RECORDS_OUTPUT) config.outputFormat = process.env.RECORDS_OUTPUT as RecordsConfig['outputFormat'];
  if (process.env.RECORDS_RETRY_ATTEMPTS) {
    const parsed = parseInt(process.env.RECORDS_RETRY_ATTEMPTS, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      config.retryAttempts = parsed;
    }
  }

  return config;
}

export function resolveOptions(cliFlags: Partial<GlobalOptions>): GlobalOptions {
  const fileConfig = loadConfig();
  const envConfig = getEnvConfig();

  // Resolution order: CLI flags > env vars > .recordsrc > defaults
  const json = cliFlags.json
    ?? (envConfig.outputFormat === 'json' ? true : undefined)
    ?? (fileConfig.outputFormat === 'json' ? true : undefined)
    ?? false;

  const quiet = cliFlags.quiet
    ?? (envConfig.outputFormat === 'quiet' ? true : undefined)
    ?? (fileConfig.outputFormat === 'quiet' ? true : undefined)
    ?? false;

  return {
    apiUrl: cliFlags.apiUrl ?? envConfig.apiUrl ?? fileConfig.apiUrl ?? DEFAULTS.apiUrl,
    serverId: cliFlags.serverId ?? (envConfig.defaultServerId || undefined) ?? (fileConfig.defaultServerId || undefined),
    environment: cliFlags.environment ?? envConfig.defaultEnvironment ?? fileConfig.defaultEnvironment ?? DEFAULTS.defaultEnvironment,
    json,
    quiet,
    verbose: cliFlags.verbose ?? false,
    noColor: cliFlags.noColor ?? (process.env.NO_COLOR !== undefined ? true : false),
    timeout: cliFlags.timeout ?? envConfig.timeout ?? fileConfig.timeout ?? DEFAULTS.timeout,
    authToken: cliFlags.authToken ?? envConfig.authToken ?? fileConfig.authToken ?? undefined,
    retryAttempts: cliFlags.retryAttempts ?? envConfig.retryAttempts ?? fileConfig.retryAttempts ?? DEFAULTS.retryAttempts,
  };
}

export function writeConfigFile(filePath: string, config: RecordsConfig): void {
  writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', 'utf-8');
  // Secure permissions if authToken is set
  if (config.authToken) {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore permission errors on Windows
    }
  }
}
