import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records run', () => {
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

  describe('run list', () => {
    it('should list runs in JSON mode', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          runs: [
            { id: 42, serverId: 1, environment: 'prod', status: 'completed', createdAt: '2026-02-24', overallScore: 95.2, errorCount: 0 },
            { id: 41, serverId: 1, environment: 'staging', status: 'completed', createdAt: '2026-02-23', overallScore: 82.1, errorCount: 3 },
          ],
          total: 42,
        }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'run', 'list', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      const output = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(output.runs).toHaveLength(2);
      expect(output.total).toBe(42);
    });

    it('should handle empty runs', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ success: true, runs: [], total: 0 }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'run', 'list', '--api-url', 'http://localhost:3000/api']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
    });
  });

  describe('run show', () => {
    it('should show run details in JSON mode', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          run: {
            id: 42, serverId: 1, environment: 'prod', status: 'completed',
            createdAt: '2026-02-24', overallScore: 95.2, errorCount: 0,
            warningCount: 5, infoCount: 12, totalResources: 150,
          },
        }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'run', 'show', '42', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      const output = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(output.run.id).toBe(42);
      expect(output.run.overallScore).toBe(95.2);
    });
  });
});
