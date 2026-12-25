import { readFileSync, writeFileSync, chmodSync, existsSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import type { RecordsConfig, GlobalOptions } from './types.js';

const CONFIG_FILENAME = '.recordsrc';
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_AUTH_TOKEN_LENGTH = 4096;

const DEFAULTS = {
  apiUrl: 'http://localhost:3000/api',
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
    const file = lstatSync(filePath);
    if (!file.isFile() || file.isSymbolicLink() || file.size > MAX_CONFIG_BYTES) {
      return { authToken: undefined };
    }
    const content = readFileSync(filePath, 'utf-8');
    const parsed = sanitizeConfig(JSON.parse(content));
    if (
      parsed.authToken
      && process.platform !== 'win32'
      && (file.mode & 0o077) !== 0
    ) {
      process.stderr.write('Ignoring authToken from insecure .recordsrc; require mode 0600 or stricter.\n');
      return { ...parsed, authToken: undefined };
    }
    return parsed;
  } catch {
    return { authToken: undefined };
  }
}

export function sanitizeConfig(value: unknown): RecordsConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const candidate = value as Record<string, unknown>;
  const outputFormat = candidate.outputFormat;
  const timeout = candidate.timeout;
  const retryAttempts = candidate.retryAttempts;
  return {
    ...(typeof candidate.apiUrl === 'string' ? { apiUrl: candidate.apiUrl } : {}),
    ...(outputFormat === 'human' || outputFormat === 'json' || outputFormat === 'quiet'
      ? { outputFormat }
      : {}),
    ...(typeof candidate.authToken === 'string' && candidate.authToken.length <= MAX_AUTH_TOKEN_LENGTH
      ? { authToken: candidate.authToken }
      : {}),
    ...(typeof timeout === 'number' && Number.isSafeInteger(timeout) && timeout > 0
      ? { timeout }
      : {}),
    ...(typeof retryAttempts === 'number' && Number.isSafeInteger(retryAttempts) && retryAttempts >= 0
      ? { retryAttempts }
      : {}),
  };
}

export function redactConfigForDisplay(config: RecordsConfig): RecordsConfig & { authToken?: string } {
  return {
    ...config,
    ...(config.authToken ? { authToken: 'configured' } : { authToken: undefined }),
  };
}

export function loadConfig(): RecordsConfig {
  // Project .recordsrc (cwd -> parent dirs)
  const projectConfig = findConfigFile(process.cwd());
  const projectValues = projectConfig ? loadConfigFile(projectConfig) : {};

  // User ~/.recordsrc
  const userConfigPath = join(homedir(), CONFIG_FILENAME);
  const userValues = existsSync(userConfigPath) ? loadConfigFile(userConfigPath) : {};

  // Merge: project overrides user overrides defaults
  const merged = { ...userValues, ...projectValues };
  if (
    projectConfig
    && projectValues.apiUrl
    && projectValues.apiUrl !== userValues.apiUrl
    && !Object.prototype.hasOwnProperty.call(projectValues, 'authToken')
  ) {
    merged.authToken = undefined;
  }
  return merged;
}

function getEnvConfig(): Partial<RecordsConfig> {
  const config: Partial<RecordsConfig> = {};

  if (process.env.RECORDS_API_URL) config.apiUrl = process.env.RECORDS_API_URL;
  if (process.env.RECORDS_AUTH_TOKEN) config.authToken = process.env.RECORDS_AUTH_TOKEN;
  if (process.env.RECORDS_OUTPUT) {
    const output = process.env.RECORDS_OUTPUT.trim();
    if (output === 'human' || output === 'json' || output === 'quiet') {
      config.outputFormat = output;
    }
  }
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
  const effectiveOutputFormat = envConfig.outputFormat ?? fileConfig.outputFormat ?? DEFAULTS.outputFormat;
  const json = cliFlags.json ?? (effectiveOutputFormat === 'json');
  const quiet = cliFlags.quiet ?? (effectiveOutputFormat === 'quiet');

  const runtimeApiUrl = cliFlags.apiUrl ?? envConfig.apiUrl;
  const apiUrl = runtimeApiUrl ?? fileConfig.apiUrl ?? DEFAULTS.apiUrl;
  const runtimeAuthToken = cliFlags.authToken ?? envConfig.authToken;
  const authToken = runtimeAuthToken
    ?? (runtimeApiUrl === undefined ? fileConfig.authToken ?? undefined : undefined);

  const cliTimeout = typeof cliFlags.timeout === 'number' && Number.isSafeInteger(cliFlags.timeout) && cliFlags.timeout > 0
    ? cliFlags.timeout
    : undefined;

  return {
    apiUrl,
    json,
    quiet,
    verbose: cliFlags.verbose ?? false,
    noColor: cliFlags.noColor ?? (process.env.NO_COLOR !== undefined ? true : false),
    timeout: cliTimeout ?? envConfig.timeout ?? fileConfig.timeout ?? DEFAULTS.timeout,
    authToken,
    retryAttempts: cliFlags.retryAttempts ?? envConfig.retryAttempts ?? fileConfig.retryAttempts ?? DEFAULTS.retryAttempts,
  };
}

export function writeConfigFile(filePath: string, config: RecordsConfig): void {
  if (existsSync(filePath)) {
    const existing = lstatSync(filePath);
    if (!existing.isFile() || existing.isSymbolicLink()) {
      throw new Error('Refusing to write CLI configuration through a non-regular file.');
    }
    if (config.authToken && process.platform !== 'win32') chmodSync(filePath, 0o600);
  }
  writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', {
    encoding: 'utf-8',
    mode: config.authToken ? 0o600 : 0o644,
  });
  // Secure permissions if authToken is set
  if (config.authToken) {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore permission errors on Windows
    }
  }
}
