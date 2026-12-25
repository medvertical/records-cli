import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../../src/index.js';
import { validateWithEngine } from '../../src/engine-validator.js';

vi.mock('../../src/engine-validator.js', () => ({
  validateWithEngine: vi.fn().mockResolvedValue([]),
}));

const engineMock = vi.mocked(validateWithEngine);

const R5_PROCEDURE = {
  resourceType: 'Procedure',
  id: 'proc-r5',
  status: 'completed',
  subject: { reference: 'Patient/p1' },
  occurrenceDateTime: '2026-01-15T10:00:00Z',
};

describe('records validate-file --fhir-version', () => {
  let tempDir: string;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'records-cli-fhir-version-'));
    // exit fires from a stdout-drain callback, so a throwing mock would
    // surface as an unhandled stream error instead of stopping the run.
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
    engineMock.mockClear();
    process.exitCode = 0;
  });

  async function runValidateFile(filePath: string, extraArgs: string[]): Promise<void> {
    await createProgram().parseAsync(['node', 'records', 'validate-file', filePath, '--engine', ...extraArgs]);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalled());
  }

  it('threads --fhir-version R5 through to the engine call', async () => {
    const filePath = join(tempDir, 'procedure-r5.json');
    writeFileSync(filePath, JSON.stringify(R5_PROCEDURE));

    await runValidateFile(filePath, ['--fhir-version', 'R5']);

    expect(engineMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceType: 'Procedure', occurrenceDateTime: '2026-01-15T10:00:00Z' }),
      undefined,
      'R5',
    );
  });

  it('accepts lowercase version values', async () => {
    const filePath = join(tempDir, 'procedure-r5.json');
    writeFileSync(filePath, JSON.stringify(R5_PROCEDURE));

    await runValidateFile(filePath, ['--fhir-version', 'r6']);

    expect(engineMock).toHaveBeenCalledWith(expect.anything(), undefined, 'R6');
  });

  it('defaults to R4 and warns when the resource carries an R5-only element', async () => {
    const filePath = join(tempDir, 'procedure-r5.json');
    writeFileSync(filePath, JSON.stringify(R5_PROCEDURE));

    await runValidateFile(filePath, []);

    expect(engineMock).toHaveBeenCalledWith(expect.anything(), undefined, 'R4');
    const stderrLines = consoleErrorSpy.mock.calls.map((call) => String(call[0]));
    expect(stderrLines.some((line) => line.includes('Procedure.occurrenceDateTime'))).toBe(true);
  });

  it('stays quiet about the R4 default when --fhir-version is explicit', async () => {
    const filePath = join(tempDir, 'procedure-r5.json');
    writeFileSync(filePath, JSON.stringify(R5_PROCEDURE));

    await runValidateFile(filePath, ['--fhir-version', 'R5']);

    const stderrLines = consoleErrorSpy.mock.calls.map((call) => String(call[0]));
    expect(stderrLines.some((line) => line.includes('R5-style element'))).toBe(false);
  });

  it('suppresses the version notice in global quiet mode', async () => {
    const filePath = join(tempDir, 'procedure-r5.json');
    writeFileSync(filePath, JSON.stringify(R5_PROCEDURE));
    await runValidateFile(filePath, ['--quiet']);
    expect(engineMock).toHaveBeenCalledWith(expect.anything(), undefined, 'R4');
    expect(consoleErrorSpy).not.toHaveBeenCalled();
  });

  it('does not warn for plain R4 resources without version markers', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));

    await runValidateFile(filePath, []);

    expect(engineMock).toHaveBeenCalledWith(expect.anything(), undefined, 'R4');
    const stderrLines = consoleErrorSpy.mock.calls.map((call) => String(call[0]));
    expect(stderrLines.some((line) => line.includes('R5-style element'))).toBe(false);
  });

  it('labels --engine results with mode "engine"', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));

    await createProgram().parseAsync(['node', 'records', '--json', 'validate-file', filePath, '--engine']);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));

    const output = JSON.parse(String(logSpy.mock.calls[0]?.[0]));
    expect(output.mode).toBe('engine');
    expect(output.results[0].mode).toBe('engine');
  });

  it('promotes --profile without --engine onto the engine profile-validation path', async () => {
    const filePath = join(tempDir, 'patient.json');
    writeFileSync(filePath, JSON.stringify({ resourceType: 'Patient', id: 'p1' }));
    const profileUrl = 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient';

    await createProgram().parseAsync(['node', 'records', 'validate-file', filePath, '--profile', profileUrl]);
    await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));

    expect(engineMock).toHaveBeenCalledWith(
      expect.objectContaining({ resourceType: 'Patient', id: 'p1' }),
      profileUrl,
      'R4',
    );
  });
});
