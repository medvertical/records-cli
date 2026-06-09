import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records status', () => {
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
    try {
      await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:3000/api']);
    } catch {
      // process.exit throws
    }

    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should output JSON when --json flag is set', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ status: 'ok', version: '1.0.0' }),
      }),
    );

    const program = createProgram();
    try {
      await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:3000/api', '--json']);
    } catch {
      // process.exit throws
    }

    expect(consoleSpy).toHaveBeenCalled();
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.status).toBe('healthy');
    expect(output.apiUrl).toBe('http://localhost:3000/api');
  });

  it('should exit 3 when server is unreachable', async () => {
    fetchSpy.mockRejectedValue(new TypeError('fetch failed'));

    const program = createProgram();
    try {
      await program.parseAsync(['node', 'records', 'status', '--api-url', 'http://localhost:9999/api']);
    } catch {
      // process.exit throws
    }

    expect(exitSpy).toHaveBeenCalledWith(3);
  });
});
