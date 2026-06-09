import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createProgram } from '../../src/index.js';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

describe('records config', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;
  let tempDir: string;
  let originalCwd: string;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit');
    }) as never);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    tempDir = mkdtempSync(join(tmpdir(), 'records-cli-test-'));
    originalCwd = process.cwd();
    process.chdir(tempDir);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    vi.restoreAllMocks();
    try { rmSync(tempDir, { recursive: true }); } catch { /* ignore */ }
  });

  describe('config get', () => {
    it('should show all config in JSON mode', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', '--json']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('should get specific key', async () => {
      writeFileSync(join(tempDir, '.recordsrc'), JSON.stringify({ apiUrl: 'http://custom:5000/api' }));

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', 'apiUrl']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      expect(consoleSpy).toHaveBeenCalledWith('http://custom:5000/api');
    });

    it('should reject unknown key', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'get', 'unknownKey']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(3);
    });
  });

  describe('config set', () => {
    it('should create .recordsrc and set value', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'set', 'apiUrl', 'http://new:3000/api']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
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

      const content = JSON.parse(readFileSync(join(tempDir, '.recordsrc'), 'utf-8'));
      expect(content.timeout).toBe(60000);
    });
  });

  describe('config init', () => {
    it('should create .recordsrc with defaults', async () => {
      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'init', '--defaults']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(0);
      const configPath = join(tempDir, '.recordsrc');
      expect(existsSync(configPath)).toBe(true);
      const content = JSON.parse(readFileSync(configPath, 'utf-8'));
      expect(content.apiUrl).toBe('http://localhost:3000/api');
      expect(content.defaultEnvironment).toBe('prod');
    });

    it('should refuse to overwrite without --defaults', async () => {
      writeFileSync(join(tempDir, '.recordsrc'), '{}');

      const program = createProgram();
      try {
        await program.parseAsync(['node', 'records', 'config', 'init']);
      } catch { /* process.exit */ }

      expect(exitSpy).toHaveBeenCalledWith(3);
    });
  });
});
