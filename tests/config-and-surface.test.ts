import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { redactConfigForDisplay, resolveOptions, writeConfigFile } from "../src/config.js";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createProgram } from "../src/index.js";
import { findBundledProfilesPath } from "../src/engine-validator.js";
import { exitAfterStdoutFlush, OutputFormatter, statusEmoji } from "../src/output.js";
import { ExitCode, type GlobalOptions } from "../src/types.js";
import { CLIError } from "../src/errors.js";
import { buildValidationJUnit } from "../src/commands/validate-file-output.js";
import { calculateConformanceRate } from "../../shared/utils/conformance-rate.js";
import { isApiKeyExpired } from "../../shared/api-key-lifecycle.js";
import { parseFhirParamFromUrl } from "../../shared/fhir-search-params.js";
import { toValidationRunLifecycleStatus } from "../../shared/validation-run-lifecycle.js";
import { resolveWorkspaceColumnProfileForSlug } from "../../shared/workspace-column-profiles.js";
import { createEhds2026ValidationSettings, createMii2026ValidationSettings } from "../../shared/validation-settings-defaults.js";
import { createRunLifecycleController } from "../src/run-control.js";

describe("config", () => {
describe('resolveOptions', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Clean env
    delete process.env.RECORDS_API_URL;
    delete process.env.RECORDS_AUTH_TOKEN;
    delete process.env.RECORDS_OUTPUT;
    delete process.env.NO_COLOR;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('should return defaults when no config or flags', () => {
    const opts = resolveOptions({});
    expect(opts.apiUrl).toBe('http://localhost:3000/api');
    expect(opts.json).toBe(false);
    expect(opts.quiet).toBe(false);
    expect(opts.verbose).toBe(false);
    expect(opts.timeout).toBe(30000);
  });

  it('should prefer CLI flags over defaults', () => {
    const opts = resolveOptions({
      apiUrl: 'http://custom:5000/api',
      json: true,
      timeout: 60000,
    });
    expect(opts.apiUrl).toBe('http://custom:5000/api');
    expect(opts.json).toBe(true);
    expect(opts.timeout).toBe(60000);
  });

  it('should read from environment variables', () => {
    process.env.RECORDS_API_URL = 'http://env:4000/api';
    const opts = resolveOptions({});
    expect(opts.apiUrl).toBe('http://env:4000/api');
  });

  it('should prefer CLI flags over environment variables', () => {
    process.env.RECORDS_API_URL = 'http://env:4000/api';
    const opts = resolveOptions({
      apiUrl: 'http://flag:9000/api',
    });
    expect(opts.apiUrl).toBe('http://flag:9000/api');
  });

  it('should detect NO_COLOR env var', () => {
    process.env.NO_COLOR = '1';
    const opts = resolveOptions({});
    expect(opts.noColor).toBe(true);
  });

  it('should handle auth token from env', () => {
    process.env.RECORDS_AUTH_TOKEN = 'secret-token';
    const opts = resolveOptions({});
    expect(opts.authToken).toBe('secret-token');
  });

  it('loads credentials only from a private regular config file', () => {
    if (process.platform === 'win32') return;
    const originalCwd = process.cwd();
    const directory = mkdtempSync(join(tmpdir(), 'records-cli-config-'));
    const configPath = join(directory, '.recordsrc');
    const warning = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      process.chdir(directory);
      writeFileSync(configPath, JSON.stringify({ authToken: 'records_secret' }), { mode: 0o644 });
      chmodSync(configPath, 0o644);
      expect(resolveOptions({}).authToken).toBeUndefined();
      expect(warning).toHaveBeenCalled();

      writeConfigFile(configPath, { authToken: 'records_secret' });
      expect(resolveOptions({}).authToken).toBe('records_secret');
    } finally {
      process.chdir(originalCwd);
      warning.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not follow a credential config symlink', () => {
    const originalCwd = process.cwd();
    const directory = mkdtempSync(join(tmpdir(), 'records-cli-config-link-'));
    try {
      const target = join(directory, 'credential.json');
      writeConfigFile(target, { authToken: 'records_secret' });
      symlinkSync(target, join(directory, '.recordsrc'));
      process.chdir(directory);
      expect(resolveOptions({}).authToken).toBeUndefined();
      expect(() => writeConfigFile(join(directory, '.recordsrc'), { authToken: 'replacement' }))
        .toThrow('non-regular file');
    } finally {
      process.chdir(originalCwd);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not send a stored token to a runtime-overridden API endpoint', () => {
    const originalCwd = process.cwd();
    const directory = mkdtempSync(join(tmpdir(), 'records-cli-endpoint-scope-'));
    try {
      process.chdir(directory);
      writeConfigFile(join(directory, '.recordsrc'), {
        apiUrl: 'https://workspace-a.example/api',
        authToken: 'records_workspace_a',
      });
      process.env.RECORDS_API_URL = 'https://workspace-b.example/api';
      expect(resolveOptions({})).toMatchObject({
        apiUrl: 'https://workspace-b.example/api',
        authToken: undefined,
      });
      process.env.RECORDS_AUTH_TOKEN = 'records_workspace_b';
      expect(resolveOptions({}).authToken).toBe('records_workspace_b');
    } finally {
      process.chdir(originalCwd);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('never returns a stored credential for display', () => {
    expect(redactConfigForDisplay({ apiUrl: 'https://records.example', authToken: 'records_secret' }))
      .toEqual({ apiUrl: 'https://records.example', authToken: 'configured' });
  });
});
});
describe("command-surface", () => {
describe('CLI command surface', () => {
  it('exposes local validation, generic project presets, and scoped release automation workflows', () => {
    const commandNames = createProgram().commands.map((command) => command.name()).sort();
    expect(commandNames).toEqual([
      'config',
      'export-corrections',
      'export-issue-proposals',
      'prepare-issue-analysis',
      'project-check',
      'release-check',
      'review-findings',
      'serve-inferno-wrapper',
      'status',
      'synderai-check',
      'validate-file',
      'validate-project',
      'verify-findings',
    ]);
  });
});
});
describe("engine-validator", () => {
describe('findBundledProfilesPath', () => {
  const originalEnv = process.env.RECORDS_BUNDLED_PROFILES_PATH;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.RECORDS_BUNDLED_PROFILES_PATH;
    else process.env.RECORDS_BUNDLED_PROFILES_PATH = originalEnv;
  });

  it('prefers RECORDS_BUNDLED_PROFILES_PATH when set', () => {
    process.env.RECORDS_BUNDLED_PROFILES_PATH = '/custom/bundled';
    expect(findBundledProfilesPath()).toBe('/custom/bundled');
  });

  it('resolves bundled profiles from both cli/src and compiled cli/dist/src', () => {
    delete process.env.RECORDS_BUNDLED_PROFILES_PATH;
    const fromSrc = findBundledProfilesPath(resolve(process.cwd(), 'cli/src'));
    const fromDist = findBundledProfilesPath(resolve(process.cwd(), 'cli/dist/src'));
    expect(fromSrc).toBeTruthy();
    expect(fromDist).toBeTruthy();
    expect(existsSync(fromSrc!)).toBe(true);
    expect(existsSync(fromDist!)).toBe(true);
  });
});
});
describe("output", () => {
const baseOptions: GlobalOptions = {
  apiUrl: 'http://localhost:3000/api',
  json: false,
  quiet: false,
  verbose: false,
  noColor: false,
  timeout: 30000,
  retryAttempts: 0,
};

describe('OutputFormatter', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should print JSON when json mode is enabled', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    out.printResult({ status: 'ok' });
    expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify({ status: 'ok' }, null, 2));
  });

  it('should suppress human output in json mode', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    out.printHuman('should not appear');
    out.printStatus('\u2705', 'should not appear');
    out.printDivider();
    // printResult was not called, so only the suppressed calls happened
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it('should suppress output in quiet mode', () => {
    const out = new OutputFormatter({ ...baseOptions, quiet: true });
    out.printHuman('should not appear');
    out.printStatus('\u2705', 'should not appear');
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it('should print human output by default', () => {
    const out = new OutputFormatter(baseOptions);
    out.printHuman('hello');
    expect(consoleSpy).toHaveBeenCalledWith('hello');
  });

  it('should print CLIError in human mode', () => {
    const out = new OutputFormatter(baseOptions);
    const error = CLIError.connectionError('http://localhost:3000/api');
    const exitCode = out.printError(error);
    expect(exitCode).toBe(ExitCode.ERROR);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('should print CLIError in json mode', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    const error = CLIError.connectionError('http://localhost:3000/api');
    const exitCode = out.printError(error);
    expect(exitCode).toBe(ExitCode.ERROR);
    expect(consoleSpy).toHaveBeenCalledOnce();
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.success).toBe(false);
    expect(output.error.code).toBe('CONNECTION_ERROR');
  });
});

describe('statusEmoji', () => {
  it('should return correct emojis', () => {
    expect(statusEmoji(ExitCode.PASS)).toBe('\u2705');
    expect(statusEmoji(ExitCode.WARN)).toBe('\u26A0\uFE0F');
    expect(statusEmoji(ExitCode.FAIL)).toBe('\u274C');
    expect(statusEmoji(ExitCode.ERROR)).toBe('\u274C');
  });
});

describe('exitAfterStdoutFlush', () => {
  it('sets exitCode immediately but defers process.exit until stdout drains', () => {
    const writeCallbacks: Array<() => void> = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
      _chunk: unknown,
      callback?: () => void,
    ) => {
      if (callback) writeCallbacks.push(callback);
      return true;
    }) as never);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    try {
      exitAfterStdoutFlush(2);
      expect(process.exitCode).toBe(2);
      expect(exitSpy).not.toHaveBeenCalled();
      writeCallbacks.forEach((callback) => callback());
      expect(exitSpy).toHaveBeenCalledWith(2);
    } finally {
      writeSpy.mockRestore();
      exitSpy.mockRestore();
      process.exitCode = 0;
    }
  });
});
});
describe("loop5-regressions", () => {
describe('Loop 5 CLI and shared regressions', () => {
  it('rejects invalid --timeout values instead of coercing to NaN', () => {
    const program = createProgram().exitOverride();
    expect(() => program.parse(['node', 'records', '--timeout', 'abc', 'status'])).toThrow();
    expect(() => program.parse(['node', 'records', '--timeout', '0', 'status'])).toThrow();
    expect(() => program.parse(['node', 'records', '--timeout', '-5', 'status'])).toThrow();
    expect(resolveOptions({ timeout: Number.NaN }).timeout).toBe(30000);
  });

  it('emits schema-valid JUnit XML when a single file has multiple errors', () => {
    const xml = buildValidationJUnit([{
      file: 'patient.json',
      resourceType: 'Patient',
      issues: [
        { severity: 'error', code: 'err-1', path: 'Patient.name', message: 'Missing name' },
        { severity: 'error', code: 'err-2', path: 'Patient.birthDate', message: 'Invalid date' },
      ],
      score: 0,
      mode: 'local',
    }]);
    expect(xml).toContain('<testsuites tests="1" failures="1">');
    expect(xml).toContain('<testsuite name="patient.json" tests="1" failures="1">');
    expect(xml.match(/<failure /g)).toHaveLength(1);
    expect(xml).toContain('Patient.name: Missing name');
    expect(xml).toContain('Patient.birthDate: Invalid date');
  });

  it('handles NaN and Infinity safely in calculateConformanceRate', () => {
    expect(calculateConformanceRate(Number.NaN, 1, 0)).toBe(0);
    expect(calculateConformanceRate(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, 0)).toBe(0);
    expect(calculateConformanceRate(10, Number.NaN, Number.NaN)).toBe(100);
  });

  it('fails closed in isApiKeyExpired on unparseable timestamps', () => {
    expect(isApiKeyExpired(null)).toBe(false);
    expect(isApiKeyExpired('not-a-date')).toBe(true);
    expect(isApiKeyExpired(new Date(Number.NaN))).toBe(true);
    expect(isApiKeyExpired(new Date(Date.now() + 60_000))).toBe(false);
  });

  it('blocks Object.prototype key lookups in shared dictionaries', () => {
    expect(parseFhirParamFromUrl('name:toString', 'foo')).toEqual({
      name: 'name:toString',
      config: { value: 'foo' },
    });
    expect(toValidationRunLifecycleStatus('constructor')).toBeNull();
    expect(resolveWorkspaceColumnProfileForSlug('toString')).toBe('neutral');
  });

  it('preserves app-level overrides in MII and EHDS 2026 presets', () => {
    const ehds = createEhds2026ValidationSettings({
      autoRevalidateAfterEdit: true,
      autoRevalidateOnVersionChange: false,
      listViewPollingInterval: 5000,
      performance: { maxConcurrent: 4, batchSize: 10, enableDeltaSearch: false },
    });
    expect(ehds.autoRevalidateAfterEdit).toBe(true);
    expect(ehds.autoRevalidateOnVersionChange).toBe(false);
    expect(ehds.listViewPollingInterval).toBe(5000);
    expect(ehds.performance.enableDeltaSearch).toBe(false);

    const mii = createMii2026ValidationSettings({
      autoRevalidateAfterEdit: true,
      listViewPollingInterval: 12000,
    });
    expect(mii.autoRevalidateAfterEdit).toBe(true);
    expect(mii.listViewPollingInterval).toBe(12000);
  });
});
});
describe("run-control", () => {
function fixture() {
  let time = 0, stopped = false, observations = 0;
  const scope = { id: 17, serverId: 4, environment: 'synthetic', jobId: 'synthetic-own-job' };
  const state = { ...scope, lifecycleStatus: 'running', queueAttempt: 1, queueLeaseOwner: 'worker:local', queueLeaseExpiresAt: '2099-01-01', stateData: {} as Record<string, unknown> };
  const client = { get: vi.fn(async () => { observations++; return { run: structuredClone(state) }; }),
    post: vi.fn(async (path, body) => { expect(path).toBe('/api/validation/bulk/stop'); expect(body).toEqual({ serverId: 4, runId: 17 });
      stopped = true; state.lifecycleStatus = 'stopped'; return { status: 'stopped' }; }) };
  let progress = () => {};
  const controller = createRunLifecycleController(client as never, { serverId: 4, environment: 'synthetic', timeoutMs: 1000, pollMs: 10 }, {
    now: () => time, sleep: async ms => { time += ms; progress(); },
  });
  const drain = () => { state.queueLeaseOwner = null as never; state.queueLeaseExpiresAt = null as never;
    state.stateData.executionDrain = { schemaVersion: 1, runId: 17, serverId: 4, jobId: scope.jobId, queueAttempt: 1,
      workerClosed: true, observedAt: '2026-11-02T12:00:00Z' }; };
  return { controller, scope, state, client, drain, setProgress: (fn: () => void) => { progress = fn; }, count: () => observations, stopped: () => stopped };
}

describe('scoped run stop and actual persisted drain', () => {
  it('waits past the stopped label for worker proof, lease release and a second stable observation', async () => {
    const f = fixture(); f.controller.bind(f.scope);
    let waits = 0; f.setProgress(() => { waits++; if (waits === 3) f.drain(); });
    const receipt = await f.controller.settle(true);
    expect(receipt).toMatchObject({ id: 17, serverId: 4, stopRequested: true, workerClosed: true, progressStable: true, leaseReleased: true });
    expect(f.count()).toBeGreaterThanOrEqual(5); expect(f.client.post).toHaveBeenCalledTimes(1);
    expect(await f.controller.settle(true)).toBe(receipt); expect(f.client.post).toHaveBeenCalledTimes(1);
  });
  it('does not stop an already terminal run but still requires its drain proof', async () => {
    const f = fixture(); f.state.lifecycleStatus = 'completed'; f.drain(); f.controller.bind(f.scope);
    expect((await f.controller.settle(true)).lifecycleStatus).toBe('completed'); expect(f.client.post).not.toHaveBeenCalled();
  });
  it.each(['missing-proof', 'expired-lease', 'wrong-job-proof', 'held-lease'] as const)('blocks cleanup for %s', async defect => {
    const f = fixture(); f.controller.bind(f.scope); f.state.lifecycleStatus = 'stopped';
    if (defect === 'expired-lease') f.state.queueLeaseExpiresAt = '2000-01-01';
    if (defect === 'wrong-job-proof' || defect === 'held-lease') {
      f.drain(); if (defect === 'held-lease') f.state.queueLeaseOwner = 'worker:still-draining';
      else (f.state.stateData.executionDrain as Record<string, unknown>).jobId = 'other-job';
    }
    await expect(f.controller.settle(true)).rejects.toThrow('cleanup remains blocked'); expect(f.controller.receipt()).toBeUndefined();
  });
  it('rejects another run/server/environment and never sends a guessed stop', async () => {
    const f = fixture();
    expect(() => f.controller.bind({ ...f.scope, serverId: 5 })).toThrow('scope');
    f.controller.bind(f.scope); f.state.id = 18;
    await expect(f.controller.settle(true)).rejects.toThrow('scope changed'); expect(f.client.post).not.toHaveBeenCalled();
  });
  it('refuses an attempt changing under the same public run ID', async () => {
    const f = fixture(); f.controller.bind(f.scope); f.setProgress(() => { f.state.queueAttempt++; });
    await expect(f.controller.settle(true)).rejects.toThrow('attempt changed');
  });
  it('propagates a permission rejection without claiming cleanup', async () => {
    const f = fixture(); f.controller.bind(f.scope); f.client.post.mockRejectedValue(new Error('403'));
    await expect(f.controller.settle(true)).rejects.toThrow('403'); expect(f.controller.receipt()).toBeUndefined();
  });
});
});
