import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';

describe('records profile', () => {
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

  describe('profile list', () => {
    it('should list packages in JSON mode', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([
          { packageId: 'de.basisprofil.r4', version: '1.5.0', profiles: 42 },
          { packageId: 'hl7.fhir.us.core', version: '6.1.0', profiles: 28 },
        ]),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'profile', 'list', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      const output = JSON.parse(consoleSpy.mock.calls[0][0]);
      expect(output.packages).toHaveLength(2);
    });

    it('should handle no packages', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'profile', 'list', '--api-url', 'http://localhost:3000/api']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
    });
  });

  describe('profile install', () => {
    it('should install a package', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          success: true,
          package: { packageId: 'de.basisprofil.r4', version: '1.5.0', profiles: 42 },
        }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'profile', 'install', 'de.basisprofil.r4', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      const [, requestInit] = fetchSpy.mock.calls[0];
      expect(requestInit.method).toBe('POST');
      const body = JSON.parse(requestInit.body);
      expect(body.packageId).toBe('de.basisprofil.r4');
    });

    it('should pass version option', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ success: true, package: { packageId: 'hl7.fhir.us.core', version: '6.1.0' } }),
      });

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'profile', 'install', 'hl7.fhir.us.core', '--pkg-version', '6.1.0', '--api-url', 'http://localhost:3000/api', '--json']);
      } catch { /* process.exit */ }

      const [, requestInit] = fetchSpy.mock.calls[0];
      const body = JSON.parse(requestInit.body);
      expect(body.version).toBe('6.1.0');
    });
  });
});
