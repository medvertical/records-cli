import { describe, expect, it, afterEach, beforeEach, vi } from "vitest";
import { withGeneratedProjectLease, type GeneratedProjectLease } from "../src/modules/generator-fsh/handoff.js";
import { sha256, boundedRead, inventory, prepareSyntheticWorkspace, requireMemoryFilesystem } from "../src/modules/generator-fsh/files.js";
import { mkdir, mkdtemp, realpath, rm, writeFile, lstat, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { compileProject, runProjectCompiler, type ProjectCompilerRunner } from "../src/modules/generator-fsh/compiler.js";
import { prepareGeneratedDefinitions, prepareProjectBasis, prepareProjectInputs, dependencyVersions, readProjectConfiguration } from "../src/modules/generator-fsh/basis.js";
import { FshProjectSession, ProjectExecutionFailure } from "../src/modules/generator-fsh/run.js";
import { executeReleaseCheck, type ReleaseCheckOptions } from "../src/release-check.js";
import { CLIError } from "../src/errors.js";
import { releaseCheckErrorJUnit, releaseCheckJUnit } from "../src/release-check-junit.js";
import { ExitCode } from "../src/types.js";
import { createHash } from "node:crypto";
import { downloadRunFindings } from "../src/release-check-artifacts.js";
import { compareProjectReports, parseProjectComparison } from "@records-fhir/validation-types/workflows/fsh-project-review";
import { inlineSourceIndex, investigationGroups, normalizedProjectPath, projectMember, reviewMarkdown, sourceIndex } from "../src/modules/generator-fsh/review.js";
import { createProgram } from "../src/index.js";
import { projectSettings } from "../src/modules/generator-fsh/validate.js";
import type { ValidationIssue } from "@records-fhir/validation-types";

describe("project-handoff", () => {
const original = () => ({ resourceType: 'Patient', id: 'synthetic', name: [{ text: 'SYNTHETIC PRIVATE TEXT' }] });
const compiled = () => [{ output: 'Patient-synthetic.json', bytesSha256: sha256('actual compiler bytes'), resource: original() }];

describe('bounded generated project handoff', () => {
  it('returns only metadata and revokes reads after the consumer settles', async () => {
    let retained: GeneratedProjectLease | undefined;
    const receipt = await withGeneratedProjectLease(compiled(), async lease => {
      retained = lease;
      const first = lease.read('Patient-synthetic.json'); first.name = [];
      expect(lease.read('Patient-synthetic.json')).toEqual(original());
      expect(() => lease.read('../Patient-synthetic.json')).toThrow('Unknown');
      expect(Object.isFrozen(lease.outputs[0])).toBe(true);
    }, new AbortController().signal);
    expect(receipt).toMatchObject({ consumerCompleted: true, externalEffects: 'caller-owned-unverified' });
    expect(JSON.stringify(receipt)).not.toContain('PRIVATE');
    expect(() => retained!.read('Patient-synthetic.json')).toThrow('expired');
  });
  it('revokes failed consumers and never reports their completion', async () => {
    let retained: GeneratedProjectLease | undefined;
    await expect(withGeneratedProjectLease(compiled(), async lease => { retained = lease; throw new Error('consumer failure'); },
      new AbortController().signal)).rejects.toThrow('consumer failure');
    expect(() => retained!.read('Patient-synthetic.json')).toThrow('expired');
  });
  it('revokes an active consumer on abort and rejects completion after abort', async () => {
    const controller = new AbortController();
    await expect(withGeneratedProjectLease(compiled(), async lease => {
      controller.abort(); expect(() => lease.read('Patient-synthetic.json')).toThrow();
    }, controller.signal)).rejects.toThrow();
  });
  it('does not invoke a consumer for duplicate, oversized or already aborted inputs', async () => {
    const abort = new AbortController(); abort.abort();
    const consume = async () => { throw new Error('must not invoke consumer'); };
    await expect(withGeneratedProjectLease(compiled(), consume, abort.signal)).rejects.not.toThrow('must not invoke');
    const files = compiled(); files.push(files[0]);
    await expect(withGeneratedProjectLease(files, consume, new AbortController().signal)).rejects.toThrow('Invalid');
    const large = compiled(); large[0].resource = { resourceType: 'Patient', id: 'synthetic', text: 'x'.repeat(8 * 1024 * 1024) };
    await expect(withGeneratedProjectLease(large, consume, new AbortController().signal)).rejects.toThrow('memory bound');
  });
});
});
describe("project-runtime", () => {
let root: string;
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'records-project-runtime-'))); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const yaml = `fhirVersion: 4.0.1
FSHOnly: true
dependencies:
  hl7.terminology.r4: 7.1.0
  hl7.fhir.uv.tools.r4: 1.1.2
  hl7.fhir.uv.extensions.r4: 5.2.0
`;
async function packageFile(id: string, version: string, dependencies = {}) {
  const folder = path.join(root, 'cache', `${id}#${version}`, 'package');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: id, version, dependencies }));
  return folder;
}
async function packages() {
  for (const [id, version] of Object.entries({ 'hl7.fhir.r4.core': '4.0.1', 'hl7.terminology.r4': '7.1.0',
    'hl7.fhir.uv.tools.r4': '1.1.2', 'hl7.fhir.uv.extensions.r4': '5.2.0' })) await packageFile(id, version);
}

describe('project compiler lifecycle and package authority', () => {
  it('kills its active child process group and waits for actual close before returning', async () => {
    const entry = path.join(root, 'active.cjs');
    await writeFile(entry, 'process.stdout.write(String(process.pid)); setInterval(()=>{},1000);');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 250);
    try {
      const result = await runProjectCompiler(entry, [], { HOME: root }, 3000, controller.signal);
      expect(result).toMatchObject({ exitCode: null, processClosed: true });
      expect(result.signal).toBeTruthy();
      if (result.stdout) expect(() => process.kill(Number(result.stdout), 0)).toThrow();
    } finally { clearTimeout(timer); }
  });
  it('enforces the compiler time limit and log bound without returning a successful partial result', async () => {
    const entry = path.join(root, 'noisy.cjs');
    await writeFile(entry, 'process.stdout.write("x".repeat(3*1024*1024)); setInterval(()=>{},1000);');
    const result = await runProjectCompiler(entry, [], { HOME: root }, 1000);
    expect(result.exitCode).toBeNull();
    expect(result.processClosed).toBe(true);
    expect(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
  it('keeps compiler logs as hashes, enforces offline npm and never forwards arbitrary environment credentials', async () => {
    const calls: NodeJS.ProcessEnv[] = [];
    const runner: ProjectCompilerRunner = vi.fn(async (_entry, args, environment) => {
      calls.push(environment);
      return { exitCode: 0, signal: null, processClosed: true, stderr: 'SECRET-COMPILER-TEXT',
        stdout: args[0] === '--version' ? 'SUSHI v3.21.0 (implements FHIR Shorthand specification v3.0.0)' : '0 Errors 2 Warnings' };
    });
    const result = await compileProject({ entry: '/compiler/app.js', project: root, scratch: root, version: '3.21.0', timeoutMs: 1000, runner });
    expect(result).toMatchObject({ succeeded: true, errors: 0, warnings: 2, processCloseObserved: true });
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(calls[0]).toMatchObject({ npm_config_offline: 'true', npm_config_fetch_retries: '0' });
    expect(Object.keys(calls[0]).sort()).toEqual(['HOME', 'LANG', 'NODE_OPTIONS', 'PATH', 'TMPDIR', 'TZ',
      'npm_config_fetch_retries', 'npm_config_fetch_timeout', 'npm_config_offline'].sort());
  });
  it('refuses an unknown compiler summary even when its exit code is zero', async () => {
    const runner: ProjectCompilerRunner = async (_entry, args) => ({ exitCode: 0, signal: null, stderr: '',
      stdout: args[0] === '--version' ? 'SUSHI v3.21.0 (implements FHIR Shorthand specification v3.0.0)' : 'no summary' });
    expect((await compileProject({ entry: '/compiler/app.js', project: root, scratch: root, version: '3.21.0', timeoutMs: 1000, runner })).succeeded).toBe(false);
  });
  it('binds the copied and original package bytes separately and detects either changing', async () => {
    await packages();
    const scratch = path.join(root, 'scratch'); await mkdir(scratch);
    const basis = await prepareProjectBasis(path.join(root, 'cache'), scratch, Buffer.from(yaml));
    await basis.verifyUnchanged(); await basis.verifyUnchanged(true);
    const file = path.join(scratch, 'home/.fhir/packages/hl7.fhir.r4.core#4.0.1/package/package.json');
    await writeFile(file, '{}');
    await expect(basis.verifyUnchanged(true)).rejects.toThrow('changed');
    await basis.verifyUnchanged();
  });
  it('refuses conflicting transitive versions unless the project owns an explicit overriding pin', async () => {
    await packages();
    await packageFile('hl7.terminology.r4', '7.1.0', { 'test.child': '1.0.0' });
    await packageFile('hl7.fhir.uv.tools.r4', '1.1.2', { 'test.child': '2.0.0' });
    await packageFile('test.child', '1.0.0'); await packageFile('test.child', '2.0.0');
    const scratch = path.join(root, 'scratch'); await mkdir(scratch);
    await expect(prepareProjectBasis(path.join(root, 'cache'), scratch, Buffer.from(yaml))).rejects.toThrow('conflict');
    const second = path.join(root, 'explicit'); await mkdir(second);
    const basis = await prepareProjectBasis(path.join(root, 'cache'), second, Buffer.from(yaml + '  test.child: 2.0.0\n'));
    expect(basis.overrides).toContainEqual({ id: 'test.child', requested: '1.0.0', selected: '2.0.0' });
  });
  it('returns a stopped metadata receipt and completed cleanup for an already aborted operation', async () => {
    const controller = new AbortController(); controller.abort();
    try {
      await new FshProjectSession().run({ project: root, packageCache: root, scratchDirectory: root, compilerEntry: '/unused/app.js', signal: controller.signal });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ProjectExecutionFailure);
      expect((error as ProjectExecutionFailure).receipt).toMatchObject({ status: 'stopped', phase: 'preflight', cleanupConfirmed: true,
        clinicalPayloadsStored: false, rawDiagnosticsStored: false });
    }
  });
  it('binds generated terminology as an unpublished RAM package and invalidates changed definitions', async () => {
    const cache = path.join(root, 'cache'); await mkdir(cache);
    const definitions = [{ resourceType: 'CodeSystem', id: 'synthetic', url: 'urn:records:synthetic:system',
      status: 'draft', content: 'complete', concept: [{ code: 'sample' }] }];
    const prepared = await prepareGeneratedDefinitions(cache, definitions, {});
    expect(prepared.receipt.definitions).toBe(1);
    expect(prepared.dependencies).toEqual({ 'records.fsh-project': '0.0.0' });
    await prepared.verifyUnchanged();
    await writeFile(path.join(cache, 'records.fsh-project#0.0.0/package/CodeSystem-synthetic.json'), '{}');
    await expect(prepared.verifyUnchanged()).rejects.toThrow('changed');
    await expect(prepareGeneratedDefinitions(cache, [...definitions, definitions[0]], {})).rejects.toThrow('Ambiguous');
  });
  it('refuses a project profile that would silently override an installed package canonical', async () => {
    const folder = await packageFile('hl7.fhir.r4.core', '4.0.1');
    const definition = { resourceType: 'StructureDefinition', id: 'Observation', url: 'http://hl7.org/fhir/StructureDefinition/Observation',
      version: '4.0.1', fhirVersion: '4.0.1', name: 'Observation', status: 'active', kind: 'resource', abstract: false, type: 'Observation' };
    await writeFile(path.join(folder, 'StructureDefinition-Observation.json'), JSON.stringify(definition));
    await expect(prepareGeneratedDefinitions(path.join(root, 'cache'), [definition], { 'hl7.fhir.r4.core': '4.0.1' })).rejects.toThrow('collides');
  });
  it('does not traverse Git history or unrelated files while binding the actual project inputs', async () => {
    await packages();
    const project = path.join(root, 'project');
    await mkdir(path.join(project, 'input/fsh'), { recursive: true });
    await mkdir(path.join(project, '.git'));
    await writeFile(path.join(project, '.git/marker'), 'unrelated');
    await writeFile(path.join(project, 'README.md'), 'unrelated');
    await writeFile(path.join(project, 'sushi-config.yaml'), yaml);
    await writeFile(path.join(project, 'input/fsh/source.fsh'), 'Instance: Control\nInstanceOf: Patient\n');
    const scratch = path.join(root, 'scratch'); await mkdir(scratch);
    const prepared = await prepareProjectInputs(project, path.join(root, 'cache'), scratch, () => {});
    expect(prepared.inputs.map(file => file.file)).toEqual(['input/fsh/source.fsh', 'sushi-config.yaml']);
  });
});
});
describe("release-check-scope", () => {
const options: ReleaseCheckOptions = { serverId: 7, environment: 'synthetic', useBaseline: false, setBaseline: true,
  jobTimeoutMs: 100, pollIntervalMs: 1, evidenceFormat: 'json', evidenceOutput: '/tmp/scope-evidence.json',
  findingsOutput: '/tmp/scope-findings.json', diagnosticsOutput: '/tmp/scope-diagnostics.json' };
const queued = { id: 20, serverId: 7, environment: 'synthetic', lifecycleStatus: 'running', passFailStatus: 'pending' };
const completed = { ...queued, lifecycleStatus: 'completed', passFailStatus: 'pass' };

function setup(start: Record<string, unknown> = queued, polled: Record<string, unknown> = completed) {
  const writes = new Map<string, string>();
  const client = {
    post: vi.fn(async (path: string) => path === '/api/validation/runs' ? { run: start } : { reportId: 'synthetic-20' }),
    get: vi.fn(async (path: string) => path === '/api/validation/runs/20' ? { run: polled } : { thresholds: {} }),
    getBinary: vi.fn(async (path: string) => ({ contentType: 'application/json', buffer: Buffer.from(JSON.stringify(path.includes('/issues/export')
      ? { meta: { runId: 20, mode: 'effective', partialRun: false }, summary: { totalIssues: 0, exportComplete: true, truncated: false }, issues: [] }
      : { runDetails: { runId: 20 } })) })),
  };
  const dependencies = { sleep: async () => undefined, writeEvidence: (path: string, bytes: Buffer) => { writes.set(path, bytes.toString('utf8')); } };
  return { client, writes, dependencies };
}

describe('release-check response scope', () => {
  it.each([
    { id: 0 }, { id: -1 }, { id: 20.5 }, { id: '20' }, { id: 2_147_483_648 },
    { serverId: 8 }, { serverId: '7' }, { environment: 'another' }, { environment: null }, { environment: undefined },
  ])('rejects an untrusted start before consuming evidence: %j', async override => {
    const { client, writes, dependencies } = setup({ ...queued, ...override });
    await expect(executeReleaseCheck(client as never, options, dependencies)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(client.get).not.toHaveBeenCalled();
    expect(client.getBinary).not.toHaveBeenCalled();
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writes.get(options.diagnosticsOutput!)!)).toMatchObject({ success: false, runId: null, evidenceOutput: null });
  });

  it.each([
    { id: 99 }, { id: undefined }, { serverId: 8 }, { serverId: '7' }, { serverId: undefined },
    { environment: 'another' }, { environment: null }, { environment: undefined },
  ])('rejects a changed polling scope while retaining only the trusted run: %j', async override => {
    const { client, writes, dependencies } = setup(queued, { ...completed, ...override });
    await expect(executeReleaseCheck(client as never, options, dependencies)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.getBinary).not.toHaveBeenCalled();
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(writes.get(options.diagnosticsOutput!)!)).toMatchObject({ success: false, runId: 20, lifecycleStatus: 'running', evidenceOutput: null });
    expect(writes.size).toBe(1);
  });

  it('preserves the server-selected environment when no environment was requested', async () => {
    const { client, dependencies } = setup({ ...queued, environment: 'live' }, { ...completed, environment: 'live' });
    expect(await executeReleaseCheck(client as never, { ...options, environment: undefined, setBaseline: false }, dependencies))
      .toMatchObject({ success: true, run: { id: 20, serverId: 7, environment: 'live' } });
    expect(client.get).toHaveBeenCalledWith('/api/validation/runs/thresholds', { serverId: 7, environment: 'live' });
  });

  it('rejects losing a known server-selected environment in a later response', async () => {
    const { client, writes, dependencies } = setup({ ...queued, environment: 'live' }, { ...completed, environment: undefined });
    await expect(executeReleaseCheck(client as never, { ...options, environment: undefined }, dependencies)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(client.getBinary).not.toHaveBeenCalled();
    expect(JSON.parse(writes.get(options.diagnosticsOutput!)!)).toMatchObject({ runId: 20, evidenceOutput: null });
  });
});
});
describe("release-check", () => {
const defaults: ReleaseCheckOptions = {
  serverId: 7,
  useBaseline: false,
  setBaseline: false,
  jobTimeoutMs: 60_000,
  pollIntervalMs: 1,
  evidenceFormat: 'json',
  evidenceOutput: '/tmp/release-evidence.json',
};

function binary() {
  return { buffer: Buffer.from('{"evidence":true}'), contentType: 'application/json' };
}

describe('release-check orchestration', () => {
  it('triggers, polls, reads the gate, downloads evidence, and promotes only a passing run', async () => {
    const writes: Array<{ path: string; body: string }> = [];
    const client = {
      post: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs') {
          return { run: { id: 31, passFailStatus: 'pending', stateData: { status: 'queued' } }, statusUrl: '/api/validation/runs/31' };
        }
        if (path.endsWith('/evidence-report')) return { reportId: 'report_31', downloadUrl: '/api/validation/runs/evidence-reports/report_31/download?format=json' };
        if (path.endsWith('/baseline')) return { success: true };
        throw new Error(`Unexpected POST ${path}`);
      }),
      get: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs/31') {
          return { run: { id: 31, passFailStatus: 'pass', completedAt: '2026-07-12T09:00:00Z', stateData: { status: 'completed' } } };
        }
        if (path === '/api/validation/runs/thresholds') return { thresholds: { maxErrors: 0 } };
        throw new Error(`Unexpected GET ${path}`);
      }),
      getBinary: vi.fn(async () => binary()),
    };

    const result = await executeReleaseCheck(client as never, {
      ...defaults, setBaseline: true, idempotencyKey: 'release-check-31',
      resourceTypes: ['Bundle'],
      searchFilters: { _tag: 'https://records.example/dataset|release-5', identifier: 'urn:release|a=b' },
    }, {
      sleep: async () => undefined,
      writeEvidence: (path, buffer) => writes.push({ path, body: buffer.toString('utf8') }),
    });

    expect(result).toMatchObject({ success: true, status: 'pass', exitCode: ExitCode.PASS });
    expect(result.baseline.set).toBe(true);
    expect(client.post).toHaveBeenCalledWith('/api/validation/runs', expect.objectContaining({
      resourceTypes: ['Bundle'],
      searchFilters: { _tag: 'https://records.example/dataset|release-5', identifier: 'urn:release|a=b' },
    }), {
      'Idempotency-Key': 'release-check-31',
    });
    expect(client.post).toHaveBeenCalledWith('/api/validation/runs/31/baseline');
    expect(writes).toEqual([{ path: '/tmp/release-evidence.json', body: '{"evidence":true}' }]);
  });

  it('resolves an active baseline, evaluates regression, preserves evidence, and does not promote', async () => {
    const client = {
      post: vi.fn(async (path: string, body?: Record<string, unknown>) => {
        if (path === '/api/validation/runs') {
          expect(body?.baselineId).toBe(22);
          return { run: { id: 32, passFailStatus: 'pass', completedAt: '2026-07-12T09:00:00Z', stateData: { status: 'completed' } } };
        }
        if (path.endsWith('/evidence-report')) return { reportId: 'report_32' };
        throw new Error(`Unexpected POST ${path}`);
      }),
      get: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs') return { runs: [{ id: 22, isBaseline: true }] };
        if (path === '/api/validation/runs/thresholds') return { thresholds: [] };
        if (path === '/api/validation/runs/32/compare/22') {
          return { comparison: { baselineRun: { id: 22 }, regression: { detected: true, severity: 'high', reasons: ['new errors'] } } };
        }
        throw new Error(`Unexpected GET ${path}`);
      }),
      getBinary: vi.fn(async () => binary()),
    };

    const result = await executeReleaseCheck(client as never, {
      ...defaults, useBaseline: true, setBaseline: true,
    }, { writeEvidence: vi.fn() });

    expect(client.get).toHaveBeenCalledWith('/api/validation/runs', {
      serverId: 7,
      environment: undefined,
      baseline: true,
      limit: 1,
    });
    expect(result).toMatchObject({ success: false, status: 'fail', exitCode: ExitCode.FAIL });
    expect(result.baseline).toEqual({ requestedId: null, resolvedId: 22, set: false });
    expect(result.evidence.reportType).toBe('delta');
    expect(client.post).not.toHaveBeenCalledWith('/api/validation/runs/32/baseline');
    expect(releaseCheckJUnit(result)).toContain('failures="1"');
    expect(releaseCheckJUnit(result)).toContain('Regression detected (high)');
  });

  it('returns a distinct operational timeout instead of a gate failure', async () => {
    let clock = 0;
    const client = {
      post: vi.fn(async () => ({ run: { id: 33, passFailStatus: 'pending', stateData: { status: 'running' } } })),
      get: vi.fn(),
      getBinary: vi.fn(),
    };

    await expect(executeReleaseCheck(client as never, {
      ...defaults, jobTimeoutMs: 10, pollIntervalMs: 10,
    }, {
      now: () => clock,
      sleep: async milliseconds => { clock += milliseconds; },
    })).rejects.toMatchObject({ code: 'TIMEOUT', exitCode: ExitCode.ERROR });
    expect(client.get).not.toHaveBeenCalled();
  });

  it('stops polling a completed no-data run and does not promote it', async () => {
    const client = {
      post: vi.fn(async () => ({ run: { id: 33, passFailStatus: 'pending', lifecycleStatus: 'running' } })),
      get: vi.fn(async () => ({ run: { id: 33, passFailStatus: 'no-data', lifecycleStatus: 'completed' } })),
      getBinary: vi.fn(),
    };
    await expect(executeReleaseCheck(client as never, { ...defaults, setBaseline: true }, {
      sleep: vi.fn(),
    })).rejects.toThrow('completed without a conformance decision (no-data)');
    expect(client.get).toHaveBeenCalledExactlyOnceWith('/api/validation/runs/33');
    expect(client.post).toHaveBeenCalledTimes(1);
  });

  it('keeps polling when completion is visible before the final gate decision', async () => {
    let polls = 0;
    const client = {
      post: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs') {
          return { run: { id: 35, passFailStatus: 'pending', stateData: { status: 'running' } } };
        }
        if (path.endsWith('/evidence-report')) return { reportId: 'report_35' };
        throw new Error(`Unexpected POST ${path}`);
      }),
      get: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs/35') {
          polls += 1;
          if (polls === 1) {
            return {
              run: {
                id: 35,
                passFailStatus: 'pending',
                completedAt: '2026-07-12T09:00:00Z',
                stateData: { status: 'completed' },
              },
            };
          }
          return {
            run: {
              id: 35,
              passFailStatus: 'pass',
              completedAt: '2026-07-12T09:00:00Z',
              stateData: { status: 'completed' },
            },
          };
        }
        if (path === '/api/validation/runs/thresholds') return { thresholds: { maxErrors: 0 } };
        throw new Error(`Unexpected GET ${path}`);
      }),
      getBinary: vi.fn(async () => binary()),
    };

    const result = await executeReleaseCheck(client as never, defaults, {
      sleep: async () => undefined,
      writeEvidence: vi.fn(),
    });

    expect(result).toMatchObject({ success: true, status: 'pass', exitCode: ExitCode.PASS });
    expect(polls).toBe(2);
  });

  it('uses exit code 2 for a warning gate and refuses baseline promotion', async () => {
    const client = {
      post: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs') {
          return { run: { id: 34, passFailStatus: 'warn', completedAt: '2026-07-12T09:00:00Z', stateData: { status: 'completed' } } };
        }
        if (path.endsWith('/evidence-report')) return { reportId: 'report_34' };
        throw new Error(`Unexpected POST ${path}`);
      }),
      get: vi.fn(async (path: string) => {
        if (path === '/api/validation/runs/thresholds') return { thresholds: { maxWarnings: 5 } };
        throw new Error(`Unexpected GET ${path}`);
      }),
      getBinary: vi.fn(async () => binary()),
    };

    const result = await executeReleaseCheck(client as never, {
      ...defaults, setBaseline: true,
    }, { writeEvidence: vi.fn() });

    expect(result).toMatchObject({ success: false, status: 'warn', exitCode: ExitCode.WARN });
    expect(result.baseline.set).toBe(false);
    expect(client.post).not.toHaveBeenCalledWith('/api/validation/runs/34/baseline');
  });

  it('renders operational failures as JUnit errors', () => {
    const xml = releaseCheckErrorJUnit(CLIError.serverError('worker unavailable'));
    expect(xml).toContain('errors="1"');
    expect(xml).toContain('worker unavailable');
  });
});


describe('release job artifacts', () => {
  it('rejects overlapping artifact paths before creating a run', async () => {
    const client = { post: vi.fn(), get: vi.fn(), getBinary: vi.fn() };
    await expect(executeReleaseCheck(client as never, { ...defaults, findingsOutput: defaults.evidenceOutput })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(client.post).not.toHaveBeenCalled();
  });
  function setup(gate = 'fail') {
    const writes = new Map<string, string>();
    const payload = { meta: { runId: 40, mode: 'effective', partialRun: false }, issues: [], summary: { totalIssues: 0, truncated: false, exportComplete: true } };
    const client = {
      post: vi.fn(async (path: string) => path === '/api/validation/runs'
        ? { run: { id: 40, passFailStatus: gate, lifecycleStatus: 'completed' } } : { reportId: 'report_40' }),
      get: vi.fn(async (path: string) => {
        if (path.includes('/compare/')) throw CLIError.serverError('Baseline is not comparable');
        return { thresholds: {} };
      }),
      getBinary: vi.fn(async (path: string) => ({ buffer: Buffer.from(path.includes('/issues/export')
        ? JSON.stringify(payload) : '{"evidence":true}'), contentType: 'application/json' })),
    };
    return { client, payload, writes, writeEvidence: (path: string, buffer: Buffer) => { writes.set(path, buffer.toString('utf8')); } };
  }
  const options = { ...defaults, findingsOutput: '/tmp/findings.json', diagnosticsOutput: '/tmp/diagnostics.json' };

  it('preserves full findings and evidence for a failing quality gate', async () => {
    const { client, writes, writeEvidence } = setup();
    expect(await executeReleaseCheck(client as never, options, { writeEvidence })).toMatchObject({
      exitCode: 1, findings: { exportComplete: true, partialRun: false, output: options.findingsOutput } });
    expect(writes.has(options.findingsOutput)).toBe(true);
    expect(writes.has(defaults.evidenceOutput)).toBe(true);
    expect(client.getBinary.mock.calls[0][0]).toContain('redactIds=true&limit=1000000');
  });

  it('preserves findings, an independent run report and diagnostics when baseline comparison fails', async () => {
    const { client, writes, writeEvidence } = setup('pass');
    await expect(executeReleaseCheck(client as never, { ...options, baselineId: 22, setBaseline: true }, { writeEvidence })).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(writes.has(options.findingsOutput)).toBe(true);
    expect(writes.has(defaults.evidenceOutput)).toBe(true);
    expect(JSON.parse(writes.get(options.diagnosticsOutput)!)).toMatchObject({ success: false, runId: 40, evidenceOutput: defaults.evidenceOutput });
    expect(client.post).toHaveBeenCalledWith('/api/validation/runs/40/evidence-report', expect.objectContaining({ reportType: 'run' }));
    expect(client.post).not.toHaveBeenCalledWith('/api/validation/runs/40/baseline');
  });

  it('does not pass or promote a run when the export is truncated', async () => {
    const { client, payload, writes, writeEvidence } = setup('pass');
    payload.summary.exportComplete = false;
    payload.summary.truncated = true;
    await expect(executeReleaseCheck(client as never, { ...options, setBaseline: true }, { writeEvidence })).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(JSON.parse(writes.get(options.diagnosticsOutput)!)).toMatchObject({ findings: { exportComplete: false } });
    expect(client.post).not.toHaveBeenCalledWith('/api/validation/runs/40/baseline');
  });

  it('keeps partial findings on operational failure using the top-level lifecycle', async () => {
    const { client, payload, writes, writeEvidence } = setup('pass');
    client.post.mockResolvedValueOnce({ run: { id: 40, passFailStatus: 'pass', lifecycleStatus: 'failed' } });
    payload.meta.partialRun = true;
    await expect(executeReleaseCheck(client as never, options, { writeEvidence })).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(JSON.parse(writes.get(options.diagnosticsOutput)!)).toMatchObject({ lifecycleStatus: 'failed', findings: { partialRun: true } });
  });

  it('records the run ID on timeout without claiming completion', async () => {
    const { client, writes, writeEvidence } = setup();
    client.post.mockResolvedValueOnce({ run: { id: 40, passFailStatus: 'pending', lifecycleStatus: 'running' } });
    await expect(executeReleaseCheck(client as never, { ...options, jobTimeoutMs: 10, pollIntervalMs: 10 }, {
      now: () => 0, sleep: async () => { throw CLIError.timeout(10, 'https://records.example/api'); }, writeEvidence,
    })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(JSON.parse(writes.get(options.diagnosticsOutput)!)).toMatchObject({ runId: 40, lifecycleStatus: 'running', findings: null, evidenceOutput: null });
  });
});
});
describe("release-grouped-findings", () => {
function exported() {
  return { meta: { aggregation: 'issue-groups', redacted: true }, filters: { runId: 17, serverId: 23 },
    groups: [{ findingIdentity: { kind: 'logical', signature: `logical:${'a'.repeat(32)}` },
      occurrences: 200000, affectedResources: 3282, code: 'invalid-unit', aspect: 'terminology', severity: 'error' }],
    summary: { totalGroups: 1, exportedGroups: 1, exportComplete: true, truncated: false } };
}
describe('large release grouped findings', () => {
  it('downloads every logical group without treating occurrence totals as row limits', async () => {
    const payload = exported(), bytes = Buffer.from(JSON.stringify(payload));
    const getBinary = vi.fn(async () => ({ buffer: bytes, contentType: 'application/json' }));
    const writer = vi.fn();
    const result = await downloadRunFindings({ getBinary }, 17, 'findings.json', 'grouped', false, writer, { serverId: 23, completed: true });
    expect(result).toMatchObject({ mode: 'grouped', exportComplete: true, partialRun: false });
    expect(getBinary).toHaveBeenCalledWith('/api/validation/results/issues/export?runId=17&serverId=23&redactIds=true');
    const saved = JSON.parse(writer.mock.calls[0][1].toString('utf8'));
    expect(saved.filters).toMatchObject({runId: 17, serverId: 23});
    expect(saved.meta).toMatchObject({scopeIdsRestoredFromRequest: true, downloadSha256: expect.stringMatching(/^[a-f0-9]{64}$/)});
  });
  it('verifies redacted upstream scope IDs before restoring the trusted run and server IDs', async () => {
    const payload: Record<string, unknown> = exported();
    payload.filters = {runId: `redacted:${createHash('sha256').update('17').digest('hex').slice(0,16)}`, serverId: `redacted:${createHash('sha256').update('23').digest('hex').slice(0,16)}`};
    const writer=vi.fn();
    await downloadRunFindings({getBinary: vi.fn(async()=>({buffer:Buffer.from(JSON.stringify(payload)),contentType:'application/json'}))},17,'findings.json','grouped',false,writer,{serverId:23,completed:true});
    expect(JSON.parse(writer.mock.calls[0][1].toString('utf8')).filters).toMatchObject({runId:17,serverId:23});
  });
  it.each(['run', 'server', 'identity', 'redaction', 'aggregation', 'missing-group'])('rejects incorrect %s evidence', async kind => {
    const payload = exported();
    if (kind === 'run') payload.filters.runId++;
    if (kind === 'server') payload.filters.serverId++;
    if (kind === 'identity') payload.groups[0].findingIdentity.signature = 'unknown';
    if (kind === 'redaction') payload.meta.redacted = false;
    if (kind === 'aggregation') payload.meta.aggregation = 'rows';
    if (kind === 'missing-group') payload.summary.totalGroups++;
    const bytes = Buffer.from(JSON.stringify(payload));
    await expect(downloadRunFindings({ getBinary: vi.fn(async () => ({ buffer: bytes, contentType: 'application/json' })) },
      17, 'findings.json', 'grouped', false, vi.fn(), { serverId: 23, completed: true })).rejects.toThrow('Grouped findings');
  });
  it('never claims an incomplete lifecycle is a complete run, even when all available groups were exported', async () => {
    const bytes = Buffer.from(JSON.stringify(exported()));
    const result = await downloadRunFindings({ getBinary: vi.fn(async () => ({ buffer: bytes, contentType: 'application/json' })) },
      17, 'findings.json', 'grouped', false, vi.fn(), { serverId: 23, completed: false });
    expect(result.partialRun).toBe(true);
  });
  it('requires a trusted server scope before downloading grouped evidence', async () => {
    const getBinary = vi.fn();
    await expect(downloadRunFindings({ getBinary }, 17, 'findings.json', 'grouped', false, vi.fn())).rejects.toThrow('trusted');
    expect(getBinary).not.toHaveBeenCalled();
  });
});
});
describe("validate-project", () => {
const configuration = `id: records.synthetic.lab
canonical: urn:records:synthetic:lab
name: SyntheticLabControl
status: draft
version: 0.0.1
fhirVersion: 4.0.1
FSHOnly: true
dependencies:
  hl7.terminology.r4: 7.1.0
  hl7.fhir.uv.tools.r4: 1.1.2
  hl7.fhir.uv.extensions.r4: 5.2.0
`;
const file = { file: 'input/fsh/lab.fsh', sha256: sha256('synthetic-source'), bytes: 200 };
const indexRow = { outputFile: 'Observation-control.json', fshName: 'Control', fshType: 'Instance',
  fshFile: 'lab.fsh', startLine: 1, endLine: 10 };
const issue: ValidationIssue = { code: 'profile-slice-min-cardinality', aspect: 'profile', severity: 'error',
  path: 'Observation.category', message: 'SECRET CLINICAL VALUE', details: { checkOutcome: 'data-finding' } };

describe('FSH project workflow contracts', () => {
  it('registers the real command with explicit compiler, cache, and optional synthetic workspace alongside RAM scratch', () => {
    const command = createProgram().commands.find(item => item.name() === 'validate-project');
    expect(command?.options.filter(option => option.mandatory).map(option => option.long)).toEqual([
      '--sushi-entry', '--package-cache',
    ]);
    expect(command?.options.map(option => option.long)).toEqual(expect.arrayContaining([
      '--scratch-dir', '--synthetic-workspace',
    ]));
  });
  it('uses exact direct and implicit versions without silently selecting latest', () => {
    expect(readProjectConfiguration(Buffer.from(configuration)).dependencies['hl7.fhir.r4.core']).toBe('4.0.1');
    for (const version of ['latest', 'current', '^2.0.0', '2.x', '../escape']) expect(() => dependencyVersions({ 'hl7.eu': version })).toThrow();
    expect(() => readProjectConfiguration(Buffer.from(configuration.replace('  hl7.fhir.uv.tools.r4: 1.1.2\n', '')))).toThrow('implicit');
  });
  it('rejects duplicate YAML keys, aliases, unsupported releases and custom resource-directory overrides', () => {
    for (const text of [configuration + 'version: 0.0.2', configuration + 'a: &a [x]\nb: *a',
      configuration.replace('4.0.1', '5.0.0'), configuration + 'parameters:\n  path-resource: /elsewhere']) {
      expect(() => readProjectConfiguration(Buffer.from(text))).toThrow();
    }
  });
  it('binds source entity ranges to actual input files without disclosing source text', () => {
    const index = sourceIndex([indexRow], [file], true);
    const member = projectMember(issue, { resourceType: 'Observation' }, indexRow.outputFile, index, true);
    expect(member.source).toMatchObject({ file: file.file, fileSha256: file.sha256, startLine: 1, endLine: 10, precision: 'fsh-entity' });
    expect(JSON.stringify(member)).not.toContain('SECRET');
    expect(sourceIndex([indexRow], [file], false).get(indexRow.outputFile)).not.toHaveProperty('file');
  });
  it.each(['../outside.fsh', '/etc/passwd', 'a\\b.fsh', 'missing.fsh'])('rejects unsafe or absent source paths: %s', fshFile => {
    expect(() => sourceIndex([{ ...indexRow, fshFile }], [file], true)).toThrow();
  });
  it('rejects ambiguous indexes and invalid line ranges', () => {
    expect(() => sourceIndex([indexRow, indexRow], [file], true)).toThrow('Ambiguous');
    expect(() => sourceIndex([{ ...indexRow, startLine: 0 }], [file], true)).toThrow();
  });
  it('keeps unmatched findings explicitly unmapped', () => {
    expect(projectMember(issue, {}, 'Observation-other.json', new Map(), true).source).toBeUndefined();
  });
  it('normalizes the engine identity comments for fresh-ID comparisons without dropping field positions', () => {
    const first = { ...issue, path: 'Bundle.entry[3].resource/*Observation/first-id*/.category' };
    const second = { ...first, path: 'Bundle.entry[3].resource/*Observation/second-id*/.category' };
    expect(projectMember(first, {}, 'Bundle-control.json', new Map(), true).key)
      .toBe(projectMember(second, {}, 'Bundle-control.json', new Map(), true).key);
    expect(normalizedProjectPath(first.path)).toBe('Bundle.entry[3].resource.category');
    expect(normalizedProjectPath('Observation.component[1].code')).toBe('Observation.component[1].code');
  });
  it('binds inline source ranges only with an exact AST assignment and compiled identity', () => {
    const source = sourceIndex([{ ...indexRow, outputFile: 'Bundle-document.json', fshName: 'Document' }], [file], true);
    const rows = [{ name: 'Document', file: 'lab.fsh', assignments: [{ path: 'entry[3].resource', name: 'InlineObservation' }] },
      { name: 'InlineObservation', file: 'lab.fsh', id: 'observation-id', startLine: 20, endLine: 30 }];
    const resources = [{ output: 'Bundle-document.json', resource: { entry: [{}, {}, {}, { resource: { id: 'observation-id' } }] } }];
    const inline = inlineSourceIndex(rows, source, [file], true, resources);
    expect([...inline.values()][0]).toMatchObject({ startLine: 20, precision: 'inline-assignment-bound' });
    expect(inlineSourceIndex(rows, source, [file], true, [{ ...resources[0], resource: { entry: [] } }]).size).toBe(0);
    expect(inlineSourceIndex([{ ...rows[0], assignments: [{ path: 'entry[+].resource', name: 'InlineObservation' }] }, rows[1]], source, [file], true, resources).size).toBe(0);
  });
  it('links an embedded issue to an indexed inline entity, falling back only to the owning output entity', () => {
    const index = sourceIndex([indexRow, { ...indexRow, outputFile: 'Bundle-document.json', fshName: 'Document', startLine: 11, endLine: 20 }], [file], true);
    const member = projectMember({ ...issue, path: 'Bundle.entry[0].resource.category' },
      { entry: [{ resource: { resourceType: 'Observation', id: 'control' } }] }, 'Bundle-document.json', index, true);
    expect(member.source?.startLine).toBe(1);
  });
  it('accounts every raw and effective occurrence once, without root-cause assertions', () => {
    const index = sourceIndex([indexRow], [file], false);
    const raw = projectMember(issue, {}, indexRow.outputFile, index, false);
    const effective = { ...raw, effective: true };
    const groups = investigationGroups([raw, raw, effective]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ raw: 2, effective: 1, rootCauseConfirmed: false, publication: 'human-review-required' });
    expect(groups[0].members).toHaveLength(3);
  });
  it('compares multisets rather than dropping duplicate occurrences', () => {
    const member = projectMember(issue, {}, 'Observation-control.json', new Map(), true);
    const before = { basisSha256: 'same', stage: 'generated', entityKeys: ['case'], members: [member, member] };
    const after = { ...before, members: [member] };
    expect(compareProjectReports(before, after)).toMatchObject({ status: 'comparable', counts: { added: 0, removed: 1, unchanged: 1 }, clinicalResolutionProven: false });
    for (const changed of [{ ...after, basisSha256: 'other' }, { ...after, stage: 'server-readback' }, { ...after, entityKeys: [] }]) {
      expect(compareProjectReports(before, changed).status).toBe('not-comparable');
    }
  });
  it('does not compare a missing cleanup or source-integrity receipt as accepted evidence', () => {
    const report = { schema: 'records.fsh-project.v1', basisSha256: sha256('basis'), stage: 'generated', entityKeys: [], members: [] };
    expect(() => parseProjectComparison(report)).toThrow();
    expect(parseProjectComparison({ ...report, inputsUnchanged: true, cleanupConfirmed: true })).toMatchObject({ stage: 'generated' });
  });
  it('enables all six developer aspects, offline authority and executable package pins', () => {
    const settings = projectSettings({ 'hl7.fhir.eu.laboratory': '2.0.0' });
    expect(settings.packageDownload?.pinnedVersions).toEqual({ 'hl7.fhir.eu.laboratory': '2.0.0' });
    expect(settings.terminologyServers).toEqual([]);
    expect(settings.aspects.custom_rule.enabled).toBe(false);
    expect(Object.values(settings.aspects).filter(aspect => aspect.enabled)).toHaveLength(6);
  });
  it('refuses symlinked inputs and disk-backed scratch without modifying them', async () => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'records-fsh-test-')));
    try {
      await writeFile(path.join(root, 'source'), 'unchanged');
      await mkdir(path.join(root, 'input'));
      await symlink(path.join(root, 'source'), path.join(root, 'input/link'));
      await expect(inventory(path.join(root, 'input'))).rejects.toThrow('Symlink');
      await expect(boundedRead(path.join(root, 'input/link'))).rejects.toThrow('Symlink');
      if (process.platform !== 'linux') await expect(requireMemoryFilesystem(root)).rejects.toThrow('tmpfs');
      expect((await boundedRead(path.join(root, 'source'))).toString()).toBe('unchanged');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('creates an isolated 0700 synthetic workspace and preserves strict tmpfs mode when omitted', async () => {
    const workspace = await prepareSyntheticWorkspace();
    try {
      const stats = await lstat(workspace);
      expect(stats.isDirectory()).toBe(true);
      if (process.platform !== 'win32') expect(stats.mode & 0o777).toBe(0o700);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }

    const session = new FshProjectSession();
    await expect(session.run({
      project: '/nonexistent',
      compilerEntry: '/nonexistent/app.js',
      packageCache: '/nonexistent',
    })).rejects.toThrow('FSH project execution failed');
  });

  it('enriches findings, groups, and review markdown with candidate .fsh.twig and PHP getter hints', () => {
    const index = sourceIndex([indexRow], [file], true);
    const member = projectMember({
      ...issue,
      profile: 'http://hl7.eu/fhir/laboratory/StructureDefinition/Observation-resultslab-eu-lab',
      path: 'Observation.category',
    }, { resourceType: 'Observation', id: 'control' }, indexRow.outputFile, index, true);
    expect(member.templateCandidates).toMatchObject({
      confidence: 'candidate',
      origin: 'public-source',
      rootCauseConfirmed: false,
      templates: expect.arrayContaining(['twig/templates/observation-resultslab-eu-lab.fsh.twig']),
      getters: expect.arrayContaining(['getters/labobservations.php']),
    });
    const groups = investigationGroups([member]);
    expect(groups[0].templateCandidates?.templates).toContain('twig/templates/observation-resultslab-eu-lab.fsh.twig');
    const md = reviewMarkdown({ stage: 'generated', status: 'findings', basisSha256: 'a'.repeat(64), members: [member] });
    expect(md).toContain('observation-resultslab-eu-lab.fsh.twig');
    expect(md).toContain('rootCauseConfirmed: false');
  });
});
});
