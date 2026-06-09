import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records baseline', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('baseline set', () => {
    it('should mark a run as baseline', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ success: true, message: 'Run marked as baseline' }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'baseline', 'set', '42', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      // Verify POST call
      const [url, requestInit] = fetchSpy.mock.calls[0];
      expect(url).toContain('/api/validation/runs/42/baseline');
      expect(requestInit.method).toBe('POST');
    });
  });

  describe('baseline compare', () => {
    it('should show improvement with exit 0', async () => {
      let callCount = 0;
      fetchSpy.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          // First call: get latest run
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({
              success: true,
              runs: [{ id: 42, serverId: 1, environment: 'prod', status: 'completed', createdAt: '2026-02-24' }],
              total: 1,
            }),
          });
        }
        // Second call: diff
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            comparison: {
              baselineRun: { id: 38, createdAt: '2026-02-15', overallScore: 93.0 },
              currentRun: { id: 42, createdAt: '2026-02-24', overallScore: 95.2 },
              scoreDelta: 2.2,
              newIssues: 0,
              resolvedIssues: 3,
              changedIssues: 1,
            },
            summaryText: 'Improvement',
          }),
        });
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'baseline', 'compare', '--server-id', '1', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('should exit 1 on regression', async () => {
      let callCount = 0;
      fetchSpy.mockImplementation(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve({
              success: true,
              runs: [{ id: 42, serverId: 1, environment: 'prod', status: 'completed' }],
              total: 1,
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            comparison: {
              baselineRun: { id: 38, createdAt: '2026-02-15', overallScore: 95.0 },
              currentRun: { id: 42, createdAt: '2026-02-24', overallScore: 80.0 },
              scoreDelta: -15.0,
              newIssues: 5,
              resolvedIssues: 0,
              changedIssues: 2,
            },
            summaryText: 'Regression',
          }),
        });
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'baseline', 'compare', '--server-id', '1', '--api-url', 'http://localhost:3000/api']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });
});
