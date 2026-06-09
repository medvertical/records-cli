import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OutputFormatter, statusEmoji } from '../src/output.js';
import { ExitCode } from '../src/types.js';
import { CLIError } from '../src/errors.js';
import type { GlobalOptions } from '../src/types.js';

const baseOptions: GlobalOptions = {
  apiUrl: 'http://localhost:3000/api',
  environment: 'prod',
  json: false,
  quiet: false,
  verbose: false,
  noColor: false,
  timeout: 30000,
};

describe('OutputFormatter', () => {
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.restoreAllMocks();
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should print JSON when json mode is enabled', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    out.printResult({ status: 'ok' });
    expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify({ status: 'ok' }, null, 2));
  });

  it('should suppress human output in json mode', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    out.printHuman('should not appear');
    out.printStatus('\u2705', 'should not appear');
    out.printDivider();
    // printResult was not called, so only the suppressed calls happened
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it('should suppress output in quiet mode', () => {
    const out = new OutputFormatter({ ...baseOptions, quiet: true });
    out.printHuman('should not appear');
    out.printStatus('\u2705', 'should not appear');
    expect(consoleSpy).not.toHaveBeenCalled();
  });

  it('should print human output by default', () => {
    const out = new OutputFormatter(baseOptions);
    out.printHuman('hello');
    expect(consoleSpy).toHaveBeenCalledWith('hello');
  });

  it('should print CLIError in human mode', () => {
    const out = new OutputFormatter(baseOptions);
    const error = CLIError.connectionError('http://localhost:3000/api');
    const exitCode = out.printError(error);
    expect(exitCode).toBe(ExitCode.ERROR);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('should print CLIError in json mode', () => {
    const out = new OutputFormatter({ ...baseOptions, json: true });
    const error = CLIError.connectionError('http://localhost:3000/api');
    const exitCode = out.printError(error);
    expect(exitCode).toBe(ExitCode.ERROR);
    expect(consoleSpy).toHaveBeenCalledOnce();
    const output = JSON.parse(consoleSpy.mock.calls[0][0]);
    expect(output.success).toBe(false);
    expect(output.error.code).toBe('CONNECTION_ERROR');
  });
});

describe('statusEmoji', () => {
  it('should return correct emojis', () => {
    expect(statusEmoji(ExitCode.PASS)).toBe('\u2705');
    expect(statusEmoji(ExitCode.WARN)).toBe('\u26A0\uFE0F');
    expect(statusEmoji(ExitCode.FAIL)).toBe('\u274C');
    expect(statusEmoji(ExitCode.ERROR)).toBe('\u274C');
  });
});
