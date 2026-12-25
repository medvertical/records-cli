import { randomBytes } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { CLIError } from './errors.js';

export function localPacketPath(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw CLIError.invalidInput('Expected a local input/output path.');
  return resolve(value);
}

export function saveLocalPacket(prefix: string, json: string, markdown: string): void {
  const jsonPath = `${prefix}.json`, markdownPath = `${prefix}.md`;
  let savedJson = false;
  try {
    mkdirSync(dirname(prefix), { recursive: true });
    writeFileSync(jsonPath, json, { flag: 'wx', mode: 0o600 });
    savedJson = true;
    writeFileSync(markdownPath, markdown, { flag: 'wx', mode: 0o600 });
  } catch {
    if (savedJson) unlinkSync(jsonPath);
    throw CLIError.invalidInput('Cannot save the local packet. Choose a writable, unused output prefix.');
  }
}

function assertNotSymlinkOrSpecial(targetPath: string): void {
  try {
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw CLIError.invalidInput('Refusing to write output to a symlink or non-regular file.');
    }
  } catch (error) {
    if (error instanceof CLIError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw CLIError.invalidInput('Cannot inspect output path. Choose a writable non-symlink file path.');
    }
  }
}

export function writePrivateFile(targetPath: string, content: string): void {
  assertNotSymlinkOrSpecial(targetPath);
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${basename(targetPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fd: number | undefined;
  try {
    fd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    writeFileSync(fd, content, 'utf8');
    closeSync(fd);
    fd = undefined;
    assertNotSymlinkOrSpecial(targetPath);
    renameSync(tempPath, targetPath);
  } catch (error) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore close error during cleanup */ }
    }
    try { unlinkSync(tempPath); } catch { /* ignore unlink error during cleanup */ }
    if (error instanceof CLIError) throw error;
    throw CLIError.invalidInput('Cannot write output file safely. Choose a writable non-symlink file path.');
  }
}
