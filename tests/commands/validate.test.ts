import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records validate', () => {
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

  it('should exit 0 for passing validation', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/api/validation/runs/thresholds')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ passThreshold: 90, warnThreshold: 70 }),
        });
      }
      if (url.includes('/api/validation/runs/1')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            run: {
              id: 1, serverId: 1, environment: 'prod', status: 'completed',
              createdAt: '2026-01-01', overallScore: 95, errorCount: 0, warningCount: 2, infoCount: 5,
            },
          }),
        });
      }
      // GET /api/validation/runs?serverId=1&...
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          runs: [{
            id: 1, serverId: 1, environment: 'prod', status: 'completed',
            createdAt: '2026-01-01', overallScore: 95, errorCount: 0,
          }],
          total: 1,
        }),
      });
    });

    const program = createProgram();
    try {
      await program.parseAsync(['node', 'records', 'validate', '1', '--api-url', 'http://localhost:3000/api', '--json']);
    } catch {
      // process.exit
    }

    expect(exitSpy).toHaveBeenCalledWith(0);
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.status).toBe('PASS');
    expect(output.score).toBe(95);
  });

  it('should exit 1 for failing validation', async () => {
    fetchSpy.mockImplementation((url: string) => {
      if (url.includes('/api/validation/runs/thresholds')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ passThreshold: 90, warnThreshold: 70 }),
        });
      }
      if (url.includes('/api/validation/runs/2')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({
            success: true,
            run: {
              id: 2, serverId: 1, environment: 'prod', status: 'completed',
              createdAt: '2026-01-01', overallScore: 50, errorCount: 15, warningCount: 8, infoCount: 3,
            },
          }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          runs: [{
            id: 2, serverId: 1, environment: 'prod', status: 'completed',
            createdAt: '2026-01-01', overallScore: 50, errorCount: 15,
          }],
          total: 1,
        }),
      });
    });

    const program = createProgram();
    try {
      await program.parseAsync(['node', 'records', 'validate', '1', '--api-url', 'http://localhost:3000/api', '--json']);
    } catch {
      // process.exit
    }

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should exit 3 when no runs found', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ success: true, runs: [], total: 0 }),
      }),
    );

    const program = createProgram();
    try {
      await program.parseAsync(['node', 'records', 'validate', '1', '--api-url', 'http://localhost:3000/api']);
    } catch {
      // process.exit
    }

    expect(exitSpy).toHaveBeenCalledWith(3);
  });
});
