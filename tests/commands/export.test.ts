/**
 * records export — Phase 1 MVP tests
 *
 * Covers the 2-step evidence-report flow (POST generate → GET download)
 * required by CLI PRD §5.3 for `--format json|csv|pdf` and `--redact-ids`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records export', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Build a fetch mock that responds to the 2-step evidence-report flow.
   * First POST returns the generated reportId; GET download returns the
   * rendered body.
   */
  function mockEvidenceReportFlow(reportBody: unknown, contentType = 'application/json'): void {
    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.includes('/evidence-report')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            reportId: 'rpt-abc-123',
            reportType: 'run',
            downloadUrl: '/api/validation/runs/evidence-reports/rpt-abc-123/download?format=json',
          }),
        });
      }
      if (url.includes('/evidence-reports/') && url.includes('/download')) {
        const body = typeof reportBody === 'string'
          ? reportBody
          : JSON.stringify(reportBody);
        return Promise.resolve({
          ok: true,
          headers: new Headers({
            'content-type': contentType,
            'content-disposition': 'attachment; filename="run-report.json"',
          }),
          arrayBuffer: () => {
            const buf = Buffer.from(body, 'utf-8');
            // Copy into a fresh, tightly-sized ArrayBuffer so the
            // consumer (client.getBinary → Buffer.from(arrayBuffer))
            // doesn't get handed the Node allocator pool.
            const ab = new ArrayBuffer(buf.byteLength);
            new Uint8Array(ab).set(buf);
            return Promise.resolve(ab);
          },
        });
      }
      return Promise.reject(new Error(`Unexpected fetch: ${url}`));
    });
  }

  it('should export a run by ID via the evidence-report flow', async () => {
    mockEvidenceReportFlow({
      id: 'rpt-abc-123',
      type: 'run',
      reproducibilityContract: { validator_version: '6.3.11' },
      summary: { totalResources: 10, totalErrors: 0 },
    });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(0);
    // Should have made both the POST (generate) and GET (download) calls
    const calls = fetchSpy.mock.calls;
    expect(calls.length).toBe(2);
    expect(calls[0][1]?.method).toBe('POST');
    expect(calls[0][0]).toContain('/api/validation/runs/42/evidence-report');

    // Parsed JSON should make it to stdout
    expect(consoleSpy).toHaveBeenCalled();
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.type).toBe('run');
  });

  it('should resolve "latest" to most recent run before exporting', async () => {
    // 3-call flow: GET runs (latest) → POST evidence-report → GET download
    let callCount = 0;
    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      callCount++;
      if (callCount === 1) {
        // Latest run lookup
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            runs: [{ id: 42, serverId: 1, environment: 'prod', status: 'completed' }],
            total: 1,
          }),
        });
      }
      if (init?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            reportId: 'rpt-xyz',
            reportType: 'run',
            downloadUrl: '/api/validation/runs/evidence-reports/rpt-xyz/download?format=json',
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'application/json' }),
        arrayBuffer: () => {
          const buf = Buffer.from(JSON.stringify({ id: 'rpt-xyz', type: 'run' }), 'utf-8');
          const ab = new ArrayBuffer(buf.byteLength);
          new Uint8Array(ab).set(buf);
          return Promise.resolve(ab);
        },
      });
    });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', 'latest',
        '--server-id', '1',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(callCount).toBe(3);
    // Middle call is the POST against the resolved runId
    expect(fetchSpy.mock.calls[1][0]).toContain('/api/validation/runs/42/evidence-report');
  });

  it('should exit 3 when "latest" used without server-id', async () => {
    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', 'latest',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(3);
  });

  it('redacts IDs by default (E-6) — POST body has redactIds: true with no flag', async () => {
    mockEvidenceReportFlow({ id: 'rpt', type: 'run' });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(0);
    const postCall = fetchSpy.mock.calls.find(c => c[1]?.method === 'POST');
    expect(postCall).toBeDefined();
    const body = JSON.parse(postCall![1].body as string);
    expect(body.redactIds).toBe(true);
    expect(body.format).toBe('json');
  });

  it('honors --no-redact-ids opt-out — POST body has redactIds: false', async () => {
    mockEvidenceReportFlow({ id: 'rpt', type: 'run' });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--no-redact-ids',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(0);
    const postCall = fetchSpy.mock.calls.find(c => c[1]?.method === 'POST');
    const body = JSON.parse(postCall![1].body as string);
    expect(body.redactIds).toBe(false);
  });

  it('keeps the legacy --redact-ids flag working as a no-op', async () => {
    mockEvidenceReportFlow({ id: 'rpt', type: 'run' });

    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--redact-ids',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(0);
    const postCall = fetchSpy.mock.calls.find(c => c[1]?.method === 'POST');
    const body = JSON.parse(postCall![1].body as string);
    expect(body.redactIds).toBe(true);
  });

  it('should reject --format pdf without --output', async () => {
    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--format', 'pdf',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    // Binary formats without --output must error out (exit 3)
    expect(exitSpy).toHaveBeenCalledWith(3);
  });

  it('should reject an invalid --format value', async () => {
    const program = createProgram();
    try {
      await program.parseAsync([
        'node', 'records', 'export', '42',
        '--format', 'xml',
        '--api-url', 'http://localhost:3000/api',
      ]);
    } catch { /* process.exit */ }

    expect(exitSpy).toHaveBeenCalledWith(3);
  });
});
