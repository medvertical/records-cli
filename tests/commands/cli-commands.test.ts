import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createProgram } from "../../src/index.js";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, mkdirSync } from "node:fs";
import path, { join } from "node:path";
import { tmpdir } from "node:os";
import { executeProjectCheck, parseProjectCheckPreset } from "../../src/commands/project-check.js";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { AIDBOX_CREATED_AT_EXTENSION_URL, PUBLICATION_TAG_SYSTEM, assertValidTag, executeSynderaiCheck, normalizeBundleForHash, uploadBundlesToAidbox } from "../../src/commands/synderai-check.js";
import { RecordsClient } from "../../src/client.js";
import { collectJsonFiles, parseFhirResource } from "../../src/commands/validate-file-input.js";
import { buildValidationJUnit, escapeXml, printValidationResults } from "../../src/commands/validate-file-output.js";
import { OutputFormatter } from "../../src/output.js";

describe("config-cmd", () => {
describe('records config', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let tempDir: string;
  let originalCwd: string;

  beforeEach(() => {
    // exit is deferred until stdout drains via exitAfterStdoutFlush.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    tempDir = mkdtempSync(join(tmpdir(), 'records-cli-test-'));
    originalCwd = process.cwd();
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    process.exitCode = 0;
    try { rmSync(tempDir, { recursive: true }); } catch { /* ignore */ }
  });

  async function expectExitCode(code: number): Promise<void> {
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(code));
  }

  describe('config get', () => {
    it('should show all config in JSON mode', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', '--json']);
      } catch { /* process.exit */ }

      await expectExitCode(0);
    });

    it('should get specific key', async () => {
      writeFileSync(join(tempDir, '.recordsrc'), JSON.stringify({ apiUrl: 'http://custom:5000/api' }));

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', 'apiUrl']);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      expect(consoleSpy).toHaveBeenCalledWith('http://custom:5000/api');
    });

    it('should reject unknown key', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', 'unknownKey']);
      } catch { /* process.exit */ }

      await expectExitCode(3);
    });
  });

  describe('config set', () => {
    it('should create .recordsrc and set value', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'set', 'apiUrl', 'http://new:3000/api']);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      const configPath = join(tempDir, '.recordsrc');
      expect(existsSync(configPath)).toBe(true);
      const content = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(content.apiUrl).toBe('http://new:3000/api');
    });

    it('should parse numeric values', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'set', 'timeout', '60000']);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      const content = JSON.parse(readFileSync(join(tempDir, '.recordsrc'), 'utf-8'));
      expect(content.timeout).toBe(60000);
    });

    it('rejects invalid typed values instead of persisting them as null', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'set', 'timeout', 'not-a-number']);
      } catch { /* process.exit */ }

      await expectExitCode(3);
      expect(existsSync(join(tempDir, '.recordsrc'))).toBe(false);
    });

    it('never prints an auth token in JSON output', async () => {
      const program = createProgram();
      try {
        await program.parseAsync([
          'node',
          'records',
          'config',
          'set',
          'authToken',
          'records_secret_value',
          '--json',
        ]);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      const rendered = consoleSpy.mock.calls.flat().join('\n');
      expect(rendered).toContain('configured');
      expect(rendered).not.toContain('records_secret_value');
    });
  });

  describe('config init', () => {
    it('should create .recordsrc with defaults', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'init', '--defaults']);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      const configPath = join(tempDir, '.recordsrc');
      expect(existsSync(configPath)).toBe(true);
      const content = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(content.apiUrl).toBe('http://localhost:3000/api');
      expect(content.outputFormat).toBe('human');
    });

    it('should refuse to overwrite without --defaults', async () => {
      writeFileSync(join(tempDir, '.recordsrc'), '{}');

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'init']);
      } catch { /* process.exit */ }

      await expectExitCode(3);
    });

    it('configures a workspace-issued key without calling anonymous registration', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const program = createProgram();
      try {
        await program.parseAsync([
          'node',
          'records',
          'config',
          'init',
          '--api-url',
          'https://records.example/api',
          '--auth-token',
          'records_pro_workspace-secret',
        ]);
      } catch { /* process.exit */ }

      await expectExitCode(0);
      expect(fetchSpy).not.toHaveBeenCalled();
      const content = JSON.parse(readFileSync(join(tempDir, '.recordsrc'), 'utf-8'));
      expect(content.apiUrl).toBe('https://records.example/api');
      expect(content.authToken).toBe('records_pro_workspace-secret');
    });
  });
});
});
describe("project-check", () => {
describe('records project-check', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'records-cli-project-check-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('rejects unknown presets cleanly', () => {
    expect(parseProjectCheckPreset('SYNDERAI')).toBe('synderai');
    expect(() => parseProjectCheckPreset('unknown-preset')).toThrow(/Unknown project-check preset/);
  });

  it('routes the synderai preset through the shared dry-run executor', async () => {
    const inputDir = join(tempDir, 'input');
    const outputDir = join(tempDir, 'out');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(inputDir, { recursive: true });
    writeFileSync(
      join(inputDir, 'Bundle-lab-1.json'),
      JSON.stringify({ resourceType: 'Bundle', type: 'document', entry: [] }),
    );

    const summary = await executeProjectCheck({
      preset: 'synderai',
      artifact: 'LAB',
      inputDir,
      outputDir,
      evidenceFormat: 'json',
      findingsMode: 'effective',
      jobTimeoutMs: 5000,
      pollIntervalMs: 100,
      dryRun: true,
    });

    expect(summary.mode).toBe('dry-run');
    expect(summary.artifact).toBe('LAB');
    expect(summary.documents).toBe(1);
    expect(summary.exitCode).toBe(0);
  });
});
});
describe("status", () => {
describe('records status', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    // exit is deferred until stdout drains via exitAfterStdoutFlush.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  async function expectExitCode(code: number): Promise<void> {
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(code));
  }

  it('should exit 0 when healthy', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/api/health/ready')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ status: 'ready', checks: { database: { status: 'healthy' } } }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'ok', version: '1.0.0', uptime: 3600 }),
      });
    });

    const program = createProgram();
    await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:3000/api']);

    await expectExitCode(0);
  });

  it('should output JSON when --json flag is set', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'ok', version: '1.0.0' }),
      }),
    );

    const program = createProgram();
    await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:3000/api', '--json']);

    await expectExitCode(0);
    expect(consoleSpy).toHaveBeenCalled();
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.status).toBe('healthy');
    expect(output.apiUrl).toBe('http://localhost:3000/api');
  });

  it('should exit 3 when server is unreachable', async () => {
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'));

    const program = createProgram();
    await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:9999/api']);

    await expectExitCode(3);
  });
});
});
describe("synderai-check", () => {
const dirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function sampleBundle(id: string, profile: string) {
  return {
    resourceType: 'Bundle',
    id,
    meta: { profile: [profile] },
    type: 'document',
    identifier: { system: 'urn:synderai:test', value: id },
    entry: [
      {
        fullUrl: `urn:uuid:comp-${id}`,
        resource: {
          resourceType: 'Composition',
          id: `comp-${id}`,
          meta: { profile: ['http://hl7.eu/fhir/eps/StructureDefinition/composition-eu-eps'] },
          status: 'final',
        },
      },
    ],
  };
}

function makeSynderaiServerFake(options: { failVerifyFindings?: boolean } = {}) {
  const aidboxStore = new Map<string, Record<string, unknown>>();
  const byIdentifier = new Map<string, string>();
  const requests: string[] = [];
  let nextId = 1;

  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = (init?.headers ?? {}) as Record<string, string>;
    requests.push(`${method} ${url.hostname}${url.pathname}${url.search}`);

    if (url.hostname === 'bxcjjmescm.aidbox.app') {
      if (url.pathname === '/auth/token') {
        return Response.json({ access_token: 'aidbox-test-token', scope: 'system/*.read system/*.write' });
      }
      if (url.pathname === '/fhir/metadata') {
        return Response.json({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1' });
      }
      if (url.pathname === '/fhir/Bundle' && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const conditional = decodeURIComponent((headers['If-None-Exist'] ?? '').replace(/^identifier=/, ''));
        const existingId = byIdentifier.get(conditional);
        if (existingId) return Response.json(aidboxStore.get(existingId), { status: 200 });
        const id = `aidbox-${nextId++}`;
        const meta = (body.meta ?? {}) as Record<string, unknown>;
        const stored = {
          ...body,
          id,
          meta: {
            ...meta,
            versionId: 'v-1',
            lastUpdated: '2026-11-25T12:00:00Z',
            extension: [{ url: AIDBOX_CREATED_AT_EXTENSION_URL, valueInstant: '2026-11-25T12:00:00Z' }],
          },
        };
        aidboxStore.set(id, stored);
        byIdentifier.set(conditional, id);
        return Response.json(stored, { status: 201 });
      }
      const match = /^\/fhir\/Bundle\/([^/]+)$/.exec(url.pathname);
      if (match && method === 'GET') {
        const stored = aidboxStore.get(match[1]);
        return stored ? Response.json(stored) : new Response(null, { status: 404 });
      }
      if (match && method === 'DELETE') {
        const stored = aidboxStore.get(match[1]);
        if (!stored) return new Response(null, { status: 404 });
        const versionId = (stored.meta as { versionId?: string }).versionId;
        if (headers['If-Match'] !== `W/"${versionId}"`) return new Response(null, { status: 412 });
        aidboxStore.delete(match[1]);
        return new Response(null, { status: 204 });
      }
    }

    if (url.hostname === 'records.invalid') {
      if (url.pathname === '/api/validation/runs' && method === 'POST') {
        return Response.json({ run: { id: 77, serverId: 460, lifecycleStatus: 'completed', passFailStatus: 'pass' } });
      }
      if (url.pathname === '/api/validation/runs/77/issues/export') {
        return Response.json({
          meta: { runId: 77, mode: 'effective', partialRun: false },
          summary: { totalIssues: 1, exportComplete: true, truncated: false },
          issues: [
            {
              code: 'profile-slice-min-cardinality',
              canonicalPath: 'Composition.section',
              resourceType: 'Composition',
              profile: 'http://hl7.eu/fhir/eps/StructureDefinition/composition-eu-eps',
              findingIdentity: { kind: 'logical', signature: `logical:${'a'.repeat(32)}` },
            },
          ],
        });
      }
      if (url.pathname === '/api/validation/results/issues/export') {
        return Response.json({
          meta: { aggregation: 'issue-groups', redacted: true },
          filters: { runId: 77, serverId: 460 },
          summary: { totalGroups: 1, exportedGroups: 1, exportComplete: true, truncated: false },
          groups: [
            {
              code: 'profile-slice-min-cardinality',
              canonicalPath: 'Composition.section',
              resourceType: 'Composition',
              profile: 'http://hl7.eu/fhir/eps/StructureDefinition/composition-eu-eps',
              occurrences: 2,
              affectedResources: 1,
              severity: 'error',
              findingIdentity: { kind: 'logical', signature: `logical:${'a'.repeat(32)}` },
            },
          ],
        });
      }
      if (url.pathname === '/api/validation/runs/thresholds') {
        return Response.json({ thresholds: { maxErrors: 0 } });
      }
      if (url.pathname === '/api/validation/runs/77/evidence-report' && method === 'POST') {
        return Response.json({ reportId: 'rep-77', downloadUrl: '/api/validation/runs/evidence-reports/rep-77/download?format=json' });
      }
      if (url.pathname === '/api/validation/runs/evidence-reports/rep-77/download') {
        return Response.json({ schemaVersion: 1, runId: 77, reportType: 'run' });
      }
      if (url.pathname === '/api/validation/runs/verify-findings' && method === 'POST') {
        if (options.failVerifyFindings) return Response.json({ error: 'verify boom' }, { status: 500 });
        return Response.json({
          verification: {
            sourceRunId: 50,
            verificationRunId: 77,
            validatorChanged: false,
            findings: [
              {
                identity: { kind: 'logical', signature: `logical:${'a'.repeat(32)}` },
                status: 'resolved',
                reason: 'Complete comparable run',
                sourceOccurrences: 1,
                remainingOccurrences: 0,
                qualityRulePassed: null,
              },
            ],
          },
        });
      }
    }

    throw new Error(`Unexpected request: ${method} ${url.toString()}`);
  });

  return { fetchImpl, aidboxStore, byIdentifier, requests };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('records synderai-check command', () => {
  it('registers synderai-check in CLI with drop-in options', () => {
    const cmd = createProgram().commands.find(c => c.name() === 'synderai-check');
    expect(cmd).toBeDefined();
    const longs = cmd?.options.map(o => o.long) ?? [];
    expect(longs).toEqual(expect.arrayContaining([
      '--artifact', '--input-dir', '--manifest', '--upload-aidbox', '--tag',
      '--server-id', '--output-dir', '--issue-manifest', '--cleanup-uploaded', '--dry-run',
    ]));
  });

  it('supports RECENT-RESULTS/{EPS} dry-run with .fsh.twig candidate hints', async () => {
    const root = await makeTempDir('synderai-check-dry-');
    const epsDir = path.join(root, 'RECENT-RESULTS', 'EPS');
    const outDir = path.join(root, 'out');
    await mkdir(epsDir, { recursive: true });
    await writeFile(
      path.join(epsDir, 'Bundle-eps-1.json'),
      JSON.stringify(sampleBundle('eps-1', 'http://hl7.eu/fhir/eps/StructureDefinition/bundle-eu-eps')),
    );

    const summary = await executeSynderaiCheck({
      artifact: 'EPS',
      inputDir: epsDir,
      outputDir: outDir,
      evidenceFormat: 'json',
      findingsMode: 'effective',
      jobTimeoutMs: 60_000,
      pollIntervalMs: 100,
      dryRun: true,
    });

    expect(summary).toMatchObject({
      mode: 'dry-run',
      artifact: 'EPS',
      documents: 1,
      entries: 1,
      exitCode: 0,
      templateHints: {
        confidence: 'candidate',
        rootCauseConfirmed: false,
        templates: expect.arrayContaining(['twig/templates/bundle-eu-eps.fsh.twig']),
      },
    });
    const written = JSON.parse(await readFile(path.join(outDir, 'synderai-check-summary.json'), 'utf8'));
    expect(written.documents).toBe(1);
  });

  it('uploads tagged Bundles to Aidbox R4, runs release-check + verify-findings, and cleans up created resources', async () => {
    const root = await makeTempDir('synderai-check-live-');
    const labDir = path.join(root, 'RECENT-RESULTS', 'LAB');
    const outDir = path.join(root, 'out');
    await mkdir(labDir, { recursive: true });
    await writeFile(
      path.join(labDir, 'Bundle-lab-1.json'),
      JSON.stringify(sampleBundle('lab-1', 'http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab')),
    );
    const issueManifest = path.join(root, 'issues.json');
    await writeFile(issueManifest, JSON.stringify({
      schemaVersion: 1,
      issues: [
        {
          url: 'https://github.com/hl7-eu/SYNDERAI/issues/152',
          sourceRunId: 50,
          findings: [{ kind: 'logical', signature: `logical:${'a'.repeat(32)}` }],
        },
      ],
    }));

    const fake = makeSynderaiServerFake();
    vi.stubGlobal('fetch', fake.fetchImpl);
    const client = new RecordsClient({
      apiUrl: 'https://records.invalid/api',
      authToken: 'records_test_key',
      timeout: 5_000,
      retryAttempts: 0,
      json: true,
      quiet: true,
      noColor: true,
      verbose: false,
    });

    const summary = await executeSynderaiCheck({
      artifact: 'LAB',
      inputDir: labDir,
      uploadAidbox: true,
      tag: 'synderai-lab-2026-11-25',
      serverId: 460,
      outputDir: outDir,
      evidenceFormat: 'json',
      findingsMode: 'effective',
      issueManifest,
      cleanupUploaded: true,
      jobTimeoutMs: 60_000,
      pollIntervalMs: 100,
    }, {
      client,
      env: {
        AIDBOX_SEED_CLIENT_ID: 'aidbox-client',
        AIDBOX_SEED_CLIENT_SECRET: 'aidbox-secret',
      },
      fetchImpl: fake.fetchImpl,
    });

    expect(summary).toMatchObject({
      mode: 'execute',
      artifact: 'LAB',
      publicationTag: 'synderai-lab-2026-11-25',
      documents: 1,
      exitCode: 0,
      upload: { performed: true, created: 1, existing: 0, readbackVerified: true },
      releaseCheck: { runId: 77, status: 'pass', gateStatus: 'pass' },
      verification: { verificationRunId: 77, success: true, exitCode: 0 },
      cleanup: { performed: true, eligible: 1, deleted: 1, existingPreserved: 0 },
      templateHints: {
        confidence: 'candidate',
        rootCauseConfirmed: false,
        templates: expect.arrayContaining(['twig/templates/composition-eu-eps.fsh.twig']),
      },
    });
    expect(fake.aidboxStore.size).toBe(0);

    const savedFindings = JSON.parse(await readFile(path.join(outDir, 'findings.json'), 'utf8'));
    expect(savedFindings.meta.runId).toBe(77);
    const savedEvidence = JSON.parse(await readFile(path.join(outDir, 'evidence.json'), 'utf8'));
    expect(savedEvidence.runId).toBe(77);
    const savedVerification = JSON.parse(await readFile(path.join(outDir, 'finding-verification.json'), 'utf8'));
    expect(savedVerification.success).toBe(true);
    const summaryRaw = await readFile(path.join(outDir, 'synderai-check-summary.json'), 'utf8');
    expect(summaryRaw).not.toContain('aidbox-secret');
    expect(summaryRaw).not.toContain('records_test_key');
  });

  it('strips only Aidbox created-at extension when normalizing Bundles for hash comparison', () => {
    const normalized = normalizeBundleForHash({
      resourceType: 'Bundle',
      id: 'srv-1',
      meta: {
        versionId: '1',
        lastUpdated: '2026-11-25T10:00:00Z',
        extension: [
          { url: AIDBOX_CREATED_AT_EXTENSION_URL, valueInstant: '2026-11-25T10:00:00Z' },
          { url: 'https://example.org/unknown-ext', valueString: 'keep-me' },
        ],
      },
      type: 'document',
    }, { omitAidboxCreatedAt: true });

    expect(normalized).toEqual({
      resourceType: 'Bundle',
      meta: { extension: [{ url: 'https://example.org/unknown-ext', valueString: 'keep-me' }] },
      type: 'document',
    });
  });

  it('cleans up uploaded Aidbox Bundles when verifyGitHubFindings fails after release-check', async () => {
    const root = await makeTempDir('synderai-check-cleanup-leak-');
    const labDir = path.join(root, 'RECENT-RESULTS', 'LAB');
    const outDir = path.join(root, 'out');
    await mkdir(labDir, { recursive: true });
    await writeFile(
      path.join(labDir, 'Bundle-lab-1.json'),
      JSON.stringify(sampleBundle('lab-1', 'http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab')),
    );
    const issueManifest = path.join(root, 'issues.json');
    await writeFile(issueManifest, JSON.stringify({
      schemaVersion: 1,
      issues: [{ url: 'https://github.com/hl7-eu/SYNDERAI/issues/152', sourceRunId: 50, findings: [{ kind: 'logical', signature: `logical:${'a'.repeat(32)}` }] }],
    }));

    const fake = makeSynderaiServerFake({ failVerifyFindings: true });
    vi.stubGlobal('fetch', fake.fetchImpl);
    const client = new RecordsClient({
      apiUrl: 'https://records.invalid/api', authToken: 'records_test_key',
      timeout: 5_000, retryAttempts: 0, json: true, quiet: true, noColor: true, verbose: false,
    });

    await expect(executeSynderaiCheck({
      artifact: 'LAB', inputDir: labDir, uploadAidbox: true, tag: 'synderai-lab-2026-11-28',
      serverId: 460, outputDir: outDir, evidenceFormat: 'json', findingsMode: 'effective',
      issueManifest, cleanupUploaded: true, jobTimeoutMs: 60_000, pollIntervalMs: 100,
    }, {
      client, env: { AIDBOX_SEED_CLIENT_ID: 'aidbox-client', AIDBOX_SEED_CLIENT_SECRET: 'aidbox-secret' }, fetchImpl: fake.fetchImpl,
    })).rejects.toThrow();

    expect(fake.aidboxStore.size).toBe(0);
    expect(fake.requests.some(req => req.startsWith('DELETE bxcjjmescm.aidbox.app/fhir/Bundle/'))).toBe(true);
  });

  it('handles conditional-post HTTP 200 for an existing Bundle with an older tag and rejects modified source content', async () => {
    const root = await makeTempDir('synderai-check-reupload-');
    const labDir = path.join(root, 'RECENT-RESULTS', 'LAB');
    const outDir = path.join(root, 'out');
    await mkdir(labDir, { recursive: true });
    const bundle = sampleBundle('lab-1', 'http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab');
    const bundleFile = path.join(labDir, 'Bundle-lab-1.json');
    await writeFile(bundleFile, JSON.stringify(bundle));

    const fake = makeSynderaiServerFake();
    const seeded = {
      ...bundle,
      id: 'aidbox-preexisting',
      meta: {
        ...bundle.meta,
        versionId: 'v-old',
        lastUpdated: '2026-11-01T00:00:00Z',
        tag: [{ system: PUBLICATION_TAG_SYSTEM, code: 'synderai-lab-2026-11-01' }],
        extension: [{ url: AIDBOX_CREATED_AT_EXTENSION_URL, valueInstant: '2026-11-01T00:00:00Z' }],
      },
    };
    fake.aidboxStore.set('aidbox-preexisting', seeded);
    fake.byIdentifier.set('urn:synderai:test|lab-1', 'aidbox-preexisting');
    vi.stubGlobal('fetch', fake.fetchImpl);

    const client = new RecordsClient({
      apiUrl: 'https://records.invalid/api', authToken: 'records_test_key',
      timeout: 5_000, retryAttempts: 0, json: true, quiet: true, noColor: true, verbose: false,
    });

    const summary = await executeSynderaiCheck({
      artifact: 'LAB', inputDir: labDir, uploadAidbox: true, uploadMethod: 'conditional-post',
      tag: 'synderai-lab-2026-11-28', serverId: 460, outputDir: outDir,
      evidenceFormat: 'json', findingsMode: 'effective', cleanupUploaded: true,
      jobTimeoutMs: 60_000, pollIntervalMs: 100,
    }, {
      client, env: { AIDBOX_SEED_CLIENT_ID: 'aidbox-client', AIDBOX_SEED_CLIENT_SECRET: 'aidbox-secret' }, fetchImpl: fake.fetchImpl,
    });

    expect(summary.upload).toMatchObject({ performed: true, created: 0, existing: 1, readbackVerified: true });
    expect(summary.upload?.receipts[0]).toMatchObject({ outcome: 'existing', existingPublicationTag: 'synderai-lab-2026-11-01', readbackVerified: true });
    expect(summary.cleanup).toEqual({ performed: true, eligible: 0, deleted: 0, existingPreserved: 1 });
    expect(fake.aidboxStore.has('aidbox-preexisting')).toBe(true);

    // Mutate stored source content on Aidbox — readback verification must still fail.
    fake.aidboxStore.set('aidbox-preexisting', { ...seeded, type: 'collection' });
    await expect(uploadBundlesToAidbox(
      [{ file: bundleFile, datasetCode: 'lab', identifier: 'urn:synderai:test|lab-1', entries: 1, sourceSha256: 'unused' }],
      'synderai-lab-2026-11-28',
      { baseUrl: 'https://bxcjjmescm.aidbox.app/fhir', uploadMethod: 'conditional-post', env: { AIDBOX_SEED_CLIENT_ID: 'c', AIDBOX_SEED_CLIENT_SECRET: 's' }, fetchImpl: fake.fetchImpl },
    )).rejects.toThrow(/source SHA-256 mismatch/);
  });

  it.each(['', 'bad tag', 'tag/slash', 'tag|pipe', 'a'.repeat(65)])('rejects invalid --tag value %j', async badTag => {
    expect(() => assertValidTag(badTag)).toThrow(/Invalid --tag/);
    const root = await makeTempDir('synderai-check-bad-tag-');
    const labDir = path.join(root, 'RECENT-RESULTS', 'LAB');
    await mkdir(labDir, { recursive: true });
    await writeFile(path.join(labDir, 'Bundle-lab-1.json'), JSON.stringify(sampleBundle('lab-1', 'http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab')));
    await expect(executeSynderaiCheck({
      artifact: 'LAB', inputDir: labDir, tag: badTag, outputDir: path.join(root, 'out'),
      evidenceFormat: 'json', findingsMode: 'effective', jobTimeoutMs: 60_000, pollIntervalMs: 100, dryRun: true,
    })).rejects.toThrow(/Invalid --tag/);
  });

  it('supports --findings-mode grouped in both CLI option parsing and live execution', async () => {
    const root = await makeTempDir('synderai-check-grouped-');
    const labDir = path.join(root, 'RECENT-RESULTS', 'LAB');
    const outDir = path.join(root, 'out');
    await mkdir(labDir, { recursive: true });
    await writeFile(path.join(labDir, 'Bundle-lab-1.json'), JSON.stringify(sampleBundle('lab-1', 'http://hl7.eu/fhir/laboratory/StructureDefinition/Bundle-eu-lab')));

    const fake = makeSynderaiServerFake();
    vi.stubGlobal('fetch', fake.fetchImpl);
    const client = new RecordsClient({
      apiUrl: 'https://records.invalid/api', authToken: 'records_test_key',
      timeout: 5_000, retryAttempts: 0, json: true, quiet: true, noColor: true, verbose: false,
    });

    const summary = await executeSynderaiCheck({
      artifact: 'LAB', inputDir: labDir, serverId: 460, outputDir: outDir,
      evidenceFormat: 'json', findingsMode: 'grouped', jobTimeoutMs: 60_000, pollIntervalMs: 100,
    }, { client, fetchImpl: fake.fetchImpl });

    expect(summary.exitCode).toBe(0);
    expect(fake.requests.some(req => req.startsWith('GET records.invalid/api/validation/results/issues/export'))).toBe(true);
    const savedFindings = JSON.parse(await readFile(path.join(outDir, 'findings.json'), 'utf8'));
    expect(savedFindings.groups).toHaveLength(1);
    expect(summary.templateHints.templates).toContain('twig/templates/composition-eu-eps.fsh.twig');

    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createProgram().parseAsync([
      'node', 'records', '--json', 'synderai-check', 'LAB', '--input-dir', labDir,
      '--output-dir', path.join(root, 'dry-out'), '--findings-mode', 'grouped', '--dry-run',
    ]);
    expect(process.exitCode).toBe(0);
  });
});
});
describe("validate-file-model", () => {
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('validate-file input and output models', () => {
  it('rejects JSON primitives and arrays as FHIR resources', () => {
    expect(() => parseFhirResource('null')).toThrow(/JSON object/);
    expect(() => parseFhirResource('[]')).toThrow(/JSON object/);
    expect(parseFhirResource('{"resourceType":"Patient"}')).toEqual({ resourceType: 'Patient' });
  });

  it('collects only regular JSON files in deterministic path order', () => {
    const directory = mkdtempSync(join(tmpdir(), 'records-cli-input-'));
    temporaryDirectories.push(directory);
    mkdirSync(join(directory, 'nested'));
    writeFileSync(join(directory, 'z.json'), '{}');
    writeFileSync(join(directory, 'a.JSON'), '{}');
    writeFileSync(join(directory, 'ignored.txt'), '{}');
    writeFileSync(join(directory, 'nested', 'b.json'), '{}');

    expect(collectJsonFiles(directory).map((file) => file.slice(directory.length + 1))).toEqual([
      'a.JSON',
      'nested/b.json',
      'z.json',
    ]);
  });

  it('escapes every dynamic JUnit field and removes invalid XML characters', () => {
    expect(escapeXml(`<&"'\u0000`)).toBe('&lt;&amp;&quot;&apos;');
    const xml = buildValidationJUnit([{
      file: 'patient<&.json',
      resourceType: 'Patient"',
      issues: [{ severity: 'error', code: 'bad<code', path: 'name&', message: `broken\u0000"` }],
      score: 0,
      mode: 'local',
    }]);
    expect(xml).toContain('name="patient&lt;&amp;.json"');
    expect(xml).toContain('name="Patient&quot;"');
    expect(xml).toContain('type="bad&lt;code"');
    expect(xml).not.toContain('\u0000');
  });

  it('treats fatal issues as JUnit failures and omits the local-only upsell for engine mode', () => {
    const xml = buildValidationJUnit([{
      file: 'patient.json',
      resourceType: 'Patient',
      issues: [{ severity: 'fatal', code: 'fatal-parse', message: 'Broken resource' }],
      score: 0,
      mode: 'engine',
    }]);
    expect(xml).toContain('<testsuites tests="1" failures="1">');
    expect(xml).toContain('type="fatal-parse"');

    const lines: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    try {
      const out = new OutputFormatter({ apiUrl: 'http://localhost', timeout: 1_000, retryAttempts: 0, json: false, quiet: false, verbose: false, noColor: true });
      printValidationResults(out, 'human', [{
        file: 'patient.json',
        resourceType: 'Patient',
        issues: [{ severity: 'fatal', code: 'fatal-parse', message: 'Broken resource' }],
        score: 0,
        mode: 'engine',
      }]);
    } finally {
      logSpy.mockRestore();
    }

    const rendered = lines.join('\n');
    expect(rendered).toContain('1 error');
    expect(rendered).toContain('Broken resource');
    expect(rendered).not.toContain('additional aspects available with Records');
  });
});
});
describe("validate-file", () => {
describe('records validate-file', () => {
  let tempDir: string;
  let originalCwd: string;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    originalCwd = process.cwd();
    tempDir = mkdtempSync(join(tmpdir(), 'records-cli-validate-file-'));
    process.chdir(tempDir);

    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    // exit is deferred until stdout drains, so it fires from a stream
    // callback — a throwing mock would surface as an unhandled error.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    process.exitCode = 0;
  });

  async function expectExitCode(code: number): Promise<void> {
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(code));
  }

  it('uses the detailed validation endpoint for full API mode', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));

    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        success: true,
        data: {
          resourceType: 'Patient',
          resourceId: 'p1',
          issues: [
            {
              severity: 'warning',
              code: 'demo-warning',
              message: 'Demo warning',
              path: 'Patient.name',
            },
          ],
          summary: { score: 92 },
        },
      }),
    });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node',
        'records',
        '--api-url',
        'https://records.example.test',
        '--auth-token',
        'records_test_key',
        '--json',
        'validate-file',
        filePath,
        '--remote',
      ]);
    } catch {
      // process.exit
    }

    expect(fetchSpy).toHaveBeenCalledWith(
      'https://records.example.test/api/validation/validate-resource-detailed',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer records_test_key',
        }),
      }),
    );
    await expectExitCode(0);

    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.mode).toBe('full');
    expect(output.results[0].score).toBe(92);
    expect(output.results[0].warnings).toBe(1);
  });

  it('defaults the remote payload fhirVersion to R4', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ success: true, data: { issues: [], summary: { score: 100 } } }),
    });

    try {
      await createProgram().parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        '--auth-token', 'records_test_key', '--json',
        'validate-file', filePath, '--remote',
      ]);
    } catch { /* process.exit */ }

    await expectExitCode(0);
    const requestBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(requestBody).toMatchObject({
      resource: { resourceType: 'Patient', id: 'p1' },
      fhirVersion: 'R4',
    });
  });

  it('forwards --fhir-version into the remote payload', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ success: true, data: { issues: [], summary: { score: 100 } } }),
    });

    try {
      await createProgram().parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        '--auth-token', 'records_test_key', '--json',
        'validate-file', filePath, '--remote', '--fhir-version', 'R5',
      ]);
    } catch { /* process.exit */ }

    await expectExitCode(0);
    const requestBody = JSON.parse(fetchSpy.mock.calls[0][1].body);
    expect(requestBody.fhirVersion).toBe('R5');
  });

  it('marks JSON output unsuccessful when validation findings contain errors', async () => {
    const filePath = join(tempDir, 'invalid-patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient' }));
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        success: true,
        data: {
          issues: [{ severity: 'error', code: 'required', message: 'Missing name' }],
          summary: { score: 80 },
        },
      }),
    });

    try {
      await createProgram().parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        '--auth-token', 'records_pro_workspace', '--json',
        'validate-file', filePath, '--remote',
      ]);
    } catch { /* process.exit */ }

    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.success).toBe(false);
    expect(output.results[0].errors).toBe(1);
    await expectExitCode(1);
  });

  it('counts fatal findings as errors and exits non-zero', async () => {
    const filePath = join(tempDir, 'fatal-patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient' }));
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({
        success: true,
        data: {
          issues: [{ severity: 'fatal', code: 'fatal-structure', message: 'Unrecoverable payload error' }],
          summary: { score: 0 },
        },
      }),
    });

    try {
      await createProgram().parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        '--auth-token', 'records_pro_workspace', '--json',
        'validate-file', filePath, '--remote',
      ]);
    } catch { /* process.exit */ }

    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.success).toBe(false);
    expect(output.results[0].errors).toBe(1);
    await expectExitCode(1);
  });

  it('reports API authentication failures as infrastructure errors', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 403,
      text: () => Promise.resolve('{"error":"service unavailable"}'),
    });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        '--auth-token', 'records_pro_workspace', '--json',
        'validate-file', filePath, '--remote',
      ]);
    } catch { /* process.exit */ }

    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output).toMatchObject({
      success: false,
      error: { code: 'AUTH_ERROR' },
      exitCode: 3,
    });
    expect(output).not.toHaveProperty('results');
    await expectExitCode(3);
  });

  it('rejects remote mode before network access when no tenant key is configured', async () => {
    const savedToken = process.env.RECORDS_AUTH_TOKEN;
    delete process.env.RECORDS_AUTH_TOKEN;
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', '--api-url', 'https://records.example.test',
        'validate-file', filePath, '--remote',
      ]);
    } catch { /* process.exit */ }

    if (savedToken === undefined) delete process.env.RECORDS_AUTH_TOKEN;
    else process.env.RECORDS_AUTH_TOKEN = savedToken;

    expect(fetchSpy).not.toHaveBeenCalled();
    await expectExitCode(3);
  });
});
});
