import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { boundedRead, inventory, inventoryHash, object, sha256 } from './files.js';

const denyNetwork = `const deny = () => { throw new Error('Project compiler network access is disabled'); };
require('node:net').Socket.prototype.connect = deny;
require('node:dgram').createSocket = deny;
require('node:http').request = deny; require('node:http').get = deny;
require('node:https').request = deny; require('node:https').get = deny;
globalThis.fetch = deny;
`;
export interface CompilerOutcome { exitCode: number | null; signal: string | null; stdout: string; stderr: string; processClosed?: boolean }
export type ProjectCompilerRunner = (entry: string, args: string[], environment: NodeJS.ProcessEnv,
  timeoutMs: number, signal?: AbortSignal) => Promise<CompilerOutcome>;
export const runProjectCompiler: ProjectCompilerRunner = (entry, args, env, timeout, signal) => new Promise(resolve => {
  if (signal?.aborted) { resolve({ exitCode: null, signal: 'aborted', stdout: '', stderr: '', processClosed: true }); return; }
  const child = spawn(process.execPath, [entry, ...args], { env, cwd: env.HOME, detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', bytes = 0, refused = false;
  const kill = () => {
    refused = true;
    try {
      if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch { /* A completed child has already left its owned process group. */ }
  };
  const collect = (chunk: Buffer, stream: 'stdout' | 'stderr') => {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) { kill(); return; }
    if (stream === 'stdout') stdout += chunk.toString('utf8'); else stderr += chunk.toString('utf8');
  };
  child.stdout.on('data', (chunk: Buffer) => collect(chunk, 'stdout'));
  child.stderr.on('data', (chunk: Buffer) => collect(chunk, 'stderr'));
  child.once('error', () => { refused = true; });
  const timer = setTimeout(kill, timeout);
  signal?.addEventListener('abort', kill, { once: true });
  child.once('close', (exitCode, childSignal) => {
    clearTimeout(timer); signal?.removeEventListener('abort', kill);
    resolve({ exitCode: refused ? null : exitCode, signal: childSignal ?? (refused ? 'refused' : null), stdout, stderr, processClosed: true });
  });
});
export async function inspectProjectCompiler(entry: string) {
  if (!path.isAbsolute(entry) || path.basename(entry) !== 'app.js') throw new Error('Use the installed SUSHI dist/app.js entry');
  const packageRoot = path.resolve(path.dirname(entry), '..');
  const manifest = object(JSON.parse((await boundedRead(path.join(packageRoot, 'package.json'))).toString('utf8')));
  if (manifest.name !== 'fsh-sushi' || typeof manifest.version !== 'string') throw new Error('Expected the fsh-sushi package');
  // Include installed dependencies, not just the SUSHI entry or its declared versions.
  const moduleRoot = path.dirname(packageRoot);
  if (path.basename(moduleRoot) !== 'node_modules') throw new Error('Use an isolated npm installation of SUSHI');
  return { version: manifest.version, runtimeSha256: inventoryHash(await inventory(moduleRoot, 512 * 1024 * 1024, true)),
    executableShimsExcluded: true };
}
export async function compileProject(input: { entry: string; project: string; scratch: string; version: string;
  timeoutMs: number; signal?: AbortSignal; runner?: ProjectCompilerRunner; onBuild?: () => void }) {
  const guard = path.join(input.scratch, 'deny-network.cjs');
  await writeFile(guard, denyNetwork, { flag: 'wx', mode: 0o600 });
  const environment = { HOME: path.join(input.scratch, 'home'), PATH: path.dirname(process.execPath),
    TMPDIR: input.scratch, TZ: 'UTC', LANG: 'C.UTF-8', NODE_OPTIONS: `--require=${guard}`,
    npm_config_offline: 'true', npm_config_fetch_retries: '0', npm_config_fetch_timeout: '1000' };
  const runner = input.runner ?? runProjectCompiler;
  const version = await runner(input.entry, ['--version'], environment, 15_000, input.signal);
  if (version.exitCode !== 0 || !version.stdout.trim().startsWith(`SUSHI v${input.version} (`)) {
    throw new Error('SUSHI version banner does not match its installed package');
  }
  input.onBuild?.();
  const result = await runner(input.entry, ['build', input.project, '--out', path.join(input.scratch, 'compiled'), '--log-level', 'error'],
    environment, input.timeoutMs, input.signal);
  const summary = [...stripVTControlCharacters(`${result.stdout}\n${result.stderr}`).matchAll(/\b(\d+) Errors?\s+(\d+) Warnings?\b/g)];
  const errors = summary.length === 1 ? Number(summary[0][1]) : null;
  const warnings = summary.length === 1 ? Number(summary[0][2]) : null;
  return { exitCode: result.exitCode, signal: result.signal, errors, warnings,
    stdoutSha256: sha256(result.stdout), stderrSha256: sha256(result.stderr),
    succeeded: result.exitCode === 0 && !result.signal && errors === 0,
    processCloseObserved: result.processClosed === true,
    networkGuard: 'node-network-deny-preload' as const };
}

/** The standard index omits inline instances. Parse their direct assignments with the same installed SUSHI grammar. */
export async function readInlineSourceMetadata(input: { entry: string; project: string; scratch: string; signal?: AbortSignal }) {
  const parser = path.join(input.scratch, 'inline-source.cjs');
  const code = `const fs=require('node:fs'), path=require('node:path');
const sushi=process.argv[2], root=process.argv[3];
const {importText}=require(path.join(sushi,'dist/import/importText.js'));
const {RawFSH}=require(path.join(sushi,'dist/import/RawFSH.js'));
require(path.join(sushi,'dist/utils/FSHLogger.js')).logger.level='silent';
const files=[]; function walk(p){ for(const e of fs.readdirSync(p,{withFileTypes:true})){
 const f=path.join(p,e.name); if(e.isDirectory())walk(f);else if(e.isFile()&&f.endsWith('.fsh'))files.push(f); }}
walk(path.join(root,'input/fsh'));
const documents=importText(files.sort().map(f=>new RawFSH(fs.readFileSync(f,'utf8'),f)));
const rows=documents.flatMap(d=>[...d.instances.values()].map(i=>({name:i.name,
 file:path.relative(path.join(root,'input/fsh'),d.file),startLine:i.sourceInfo.location.startLine,endLine:i.sourceInfo.location.endLine,
 id:i.rules.find(r=>r.path==='id'&&typeof r.value==='string')?.value??i.id,
 assignments:i.rules.filter(r=>r.isInstance&&typeof r.value==='string').map(r=>({path:r.path,name:r.value}))})));
process.stdout.write(JSON.stringify(rows));`;
  await writeFile(parser, code, { mode: 0o600, flag: 'wx' });
  const result = await runProjectCompiler(parser, [path.resolve(input.entry, '../..'), input.project],
    { HOME: path.join(input.scratch, 'home'), PATH: path.dirname(process.execPath), TMPDIR: input.scratch }, 15_000, input.signal);
  if (result.exitCode !== 0 || result.signal) throw new Error('SUSHI inline source parsing failed');
  return JSON.parse(result.stdout) as unknown;
}
