import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/index.js';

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
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(originalCwd);
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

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
    expect(exitSpy).toHaveBeenCalledWith(0);

    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.mode).toBe('full');
    expect(output.results[0].score).toBe(92);
    expect(output.results[0].warnings).toBe(1);
  });
});
