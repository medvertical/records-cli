import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdtemp, open, readdir, realpath, statfs } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const sha256 = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object');
  return value as Record<string, unknown>;
}
export function relativeFile(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512 || !/^[A-Za-z0-9_./-]+$/.test(value)
    || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Expected a bounded relative source path');
  }
  return value;
}
export async function physicalDirectory(directory: string): Promise<string> {
  if (!path.isAbsolute(directory) || await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) {
    throw new Error('Use a physical absolute directory without symlinks');
  }
  return directory;
}
export async function boundedRead(file: string, maxBytes = 8 * 1024 * 1024): Promise<Buffer> {
  if (await realpath(file) !== file) throw new Error('Symlinked files are unsupported');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > maxBytes) throw new Error('Input is not a bounded regular file');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length > maxBytes || before.size !== after.size || before.mtimeMs !== after.mtimeMs
      || before.ctimeMs !== after.ctimeMs) throw new Error('Input changed while reading');
    return bytes;
  } finally { await handle.close(); }
}
export interface FileReceipt { file: string; bytes: number; sha256: string; lines?: number }
export async function inventory(root: string, maximum = 256 * 1024 * 1024, excludeExecutableShims = false): Promise<FileReceipt[]> {
  await physicalDirectory(root);
  const files: FileReceipt[] = [];
  let total = 0;
  async function walk(relative: string, depth: number): Promise<void> {
    if (depth > 24) throw new Error('Tree nesting limit exceeded');
    for (const entry of (await readdir(path.join(root, relative), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (excludeExecutableShims && entry.name === '.bin' && entry.isDirectory()) continue;
      const file = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error('Symlinked tree entries are unsupported');
      if (entry.isDirectory()) await walk(file, depth + 1);
      else if (entry.isFile()) {
        const bytes = await boundedRead(path.join(root, file), 64 * 1024 * 1024);
        total += bytes.length;
        if (files.length >= 30_000 || total > maximum) throw new Error('Tree size limit exceeded');
        files.push({ file, bytes: bytes.length, sha256: sha256(bytes),
          ...(file.endsWith('.fsh') ? { lines: bytes.toString('utf8').split('\n').length } : {}) });
      } else throw new Error('Special files are unsupported');
    }
  }
  await walk('', 0);
  return files;
}
export const inventoryHash = (files: readonly FileReceipt[]) => sha256(JSON.stringify(files));

/** Select compiler inputs without walking Git history, dependencies or unrelated project files. */
export async function projectInventory(root: string): Promise<FileReceipt[]> {
  await physicalDirectory(root);
  const entries = await readdir(root);
  const configurations = entries.filter(file => /^sushi-config\.ya?ml$/.test(file));
  if (configurations.length !== 1 || entries.some(file => /^sushi-ignore/i.test(file))) throw new Error('Use one SUSHI configuration without ignored diagnostics');
  const inputRoot = path.join(root, 'input');
  await physicalDirectory(inputRoot);
  if ((await readdir(inputRoot)).some(name => name !== 'fsh')) throw new Error('The local workflow accepts FSH-only input, without predefined JSON resources');
  const fsh = await inventory(path.join(inputRoot, 'fsh'), 24 * 1024 * 1024);
  if (!fsh.length || fsh.some(file => !file.file.endsWith('.fsh'))) throw new Error('FSH input must contain only .fsh files');
  const selected = configurations.concat(entries.includes('.records-lock.json') ? ['.records-lock.json'] : []);
  const metadata: FileReceipt[] = [];
  for (const file of selected) {
    const bytes = await boundedRead(path.join(root, file), 1024 * 1024);
    metadata.push({ file, sha256: sha256(bytes), bytes: bytes.length });
  }
  const files = [...metadata, ...fsh.map(file => ({ ...file, file: `input/fsh/${file.file}` }))].sort((a, b) => a.file.localeCompare(b.file));
  if (files.reduce((sum, file) => sum + file.bytes, 0) > 24 * 1024 * 1024) throw new Error('Project input limit exceeded');
  return files;
}

/** A caller assertion is insufficient: compiler outputs must actually reside on tmpfs. */
export async function requireMemoryFilesystem(directory: string): Promise<void> {
  await physicalDirectory(directory);
  if (process.platform !== 'linux' || (await statfs(directory)).type !== 0x01021994) {
    throw new Error('Scratch must be a Linux tmpfs mount; use an isolated container with --tmpfs');
  }
}

/**
 * Create a safe isolated 0700 temporary workspace on macOS or Linux when --synthetic-workspace is explicitly used.
 * Callers must wipe the returned directory in a finally block.
 */
export async function prepareSyntheticWorkspace(baseDirectory?: string): Promise<string> {
  const parent = baseDirectory ? await physicalDirectory(baseDirectory) : await physicalDirectory(await realpath(os.tmpdir()));
  const workspace = await mkdtemp(path.join(parent, 'records-fsh-synthetic-'));
  await chmod(workspace, 0o700);
  if (process.platform !== 'win32') {
    const stats = await lstat(workspace);
    if (!stats.isDirectory() || stats.isSymbolicLink() || (stats.mode & 0o077) !== 0) {
      throw new Error('Synthetic workspace permissions could not be locked down to 0700');
    }
  }
  return workspace;
}
