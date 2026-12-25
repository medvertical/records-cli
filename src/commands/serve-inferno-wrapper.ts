import http from 'node:http';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { DEFAULT_ENGINE_VALIDATION_SETTINGS_R4, DEFAULT_ENGINE_VALIDATION_SETTINGS_R5, type EngineValidationSettings, type ValidationIssue } from '@records-fhir/validation-types';
import { getRecordsValidatorClass, parseFhirJson, parseFhirXml } from '@records-fhir/validator';
import { parseInfernoValidationEnvelope, toInfernoValidationResponse, toOperationOutcome } from '@records-fhir/validator/conformance';
import { findBundledProfilesPath } from '../engine-validator.js';

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_IG_BODY_BYTES = 10 * 1024;
const MAX_FILES = 50;
const MAX_PROFILES = 20;
const MAX_IGS = 20;
const MAX_INDEX_BYTES = 32 * 1024 * 1024;
/** Strict allowlists: no URLs, paths, `..`, `%`, `@`, `:`, whitespace or control characters. */
const STRICT_PACKAGE_ID = /^(?=.{1,128}$)[A-Za-z0-9][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*$/;
const STRICT_PACKAGE_VERSION = /^(?=.{1,64}$)[A-Za-z0-9](?:[A-Za-z0-9+_-]|\.(?!\.))*$/;
/** Envelope parser messages that are fixed templates (never contain request content). */
const SAFE_ENVELOPE_MESSAGE = /^(?:Invalid IG pin in validation context|Invalid or unsafe IG package pin|Inferno validation envelope requires at least one entry in filesToValidate|Invalid fileContent at filesToValidate\[\d{1,6}\])\.$/;
const ALLOW_EXAMPLE_RULE_ID = 'inferno-wrapper-allow-example-urls';

export interface InfernoWrapperServerOptions {
  port: number; host: string; fhirVersion: 'R4' | 'R5'; initialIgs: string[]; packageCacheDir?: string; allowExampleUrls?: boolean;
}

type RecordsValidatorInstance = InstanceType<Awaited<ReturnType<typeof getRecordsValidatorClass>>>;
type SendJson = (status: number, body: unknown, contentType?: string) => void;

class HttpFailure extends Error {
  constructor(public readonly statusCode: number, public readonly code: string, message: string) {
    super(message);
  }
}

function outcome(severity: string, code: string, text: string) {
  return { resourceType: 'OperationOutcome', issue: [{ severity, code, details: { text } }] };
}

const isStrictId = (id: string) => STRICT_PACKAGE_ID.test(id);
const isStrictVersion = (v: string) => STRICT_PACKAGE_VERSION.test(v);

export function parseSafePin(rawSpec: string): { id: string; version: string; pin: string } {
  const raw = typeof rawSpec === 'string' && rawSpec.length <= 200 ? rawSpec.trim() : '';
  const hashIdx = raw.indexOf('#');
  const id = hashIdx > 0 ? raw.slice(0, hashIdx) : '';
  const version = hashIdx > 0 && raw.indexOf('#', hashIdx + 1) === -1 ? raw.slice(hashIdx + 1) : '';
  if (!isStrictId(id) || !isStrictVersion(version)) throw new Error('Invalid or unsafe IG package pin.');
  return { id, version, pin: `${id}#${version}` };
}

/**
 * Bounded body reader: rejects on `Content-Length` before reading and counts bytes per
 * chunk, stopping (without buffering further data) as soon as the cap is exceeded.
 */
export function readRequestBody(req: http.IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new HttpFailure(413, 'too-costly', `Request body exceeds ${maxBytes >= 1048576 ? `${maxBytes / 1048576} MB` : `${maxBytes} byte`} limit.`);
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.off('data', onData);
        chunks.length = 0;
        req.pause();
        reject(tooLarge());
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(new HttpFailure(400, 'invalid', 'Malformed request body.')));
  });
}

function collectLocalIgs(cacheDir: string, loaded: ReadonlySet<string>): string[] {
  const result = new Set(loaded);
  try {
    for (const entry of existsSync(cacheDir) ? readdirSync(cacheDir, { withFileTypes: true }) : []) {
      const idx = entry.isDirectory() ? entry.name.indexOf('#') : -1;
      if (idx > 0 && isStrictId(entry.name.slice(0, idx)) && isStrictVersion(entry.name.slice(idx + 1))) result.add(entry.name);
    }
  } catch {
    // Ignore unreadable cache dirs.
  }
  return [...result].sort();
}

function buildPinnedVersions(igs: Iterable<string>): Record<string, string> {
  const pins: Record<string, string> = {};
  for (const entry of igs) {
    const { id, version } = parseSafePin(entry);
    pins[id] = version;
  }
  return pins;
}

function collectProfiles(cacheDir: string, loaded: ReadonlySet<string>): string[] {
  const urls = new Set<string>();
  for (const pin of loaded.size > 0 ? [...loaded] : collectLocalIgs(cacheDir, loaded)) {
    const { id, version } = parseSafePin(pin);
    for (const folder of [`${id}#${version}`, `${id}-${version}`]) {
      const indexPath = path.join(cacheDir, folder, 'package', '.index.json');
      try {
        const raw = existsSync(indexPath) ? readFileSync(indexPath) : null;
        if (!raw || raw.length > MAX_INDEX_BYTES) continue;
        const parsed = JSON.parse(raw.toString('utf8')) as { files?: Array<{ resourceType?: string; url?: string }> };
        for (const file of Array.isArray(parsed.files) ? parsed.files : []) {
          if (file?.resourceType === 'StructureDefinition' && typeof file.url === 'string' && file.url) urls.add(file.url);
        }
      } catch {
        // Ignore unreadable package indexes.
      }
    }
  }
  return [...urls].sort();
}

function parseIgBodySpec(rawBody: string, queryIg: string | null): string {
  if (queryIg && queryIg.trim()) return queryIg.trim();
  const trimmed = rawBody.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('"')) return trimmed;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed === 'string') return parsed.trim();
    const obj = (parsed && typeof parsed === 'object' ? parsed : {}) as { id?: unknown; version?: unknown; ig?: unknown };
    if (typeof obj.ig === 'string') return obj.ig.trim();
    return typeof obj.id === 'string' && typeof obj.version === 'string' ? `${obj.id.trim()}#${obj.version.trim()}` : '';
  } catch { return ''; }
}

const XML_DIAGNOSTIC_CODES: Record<string, string> = {
  'xml-text-not-allowed': 'structural-xml-text-not-allowed', 'xml-attribute-empty': 'structural-xml-attribute-empty',
  'xml-element-undefined': 'structural-unknown-element', 'xml-element-out-of-order': 'structural-xml-element-out-of-order',
  'xml-element-empty': 'structural-xml-element-empty',
};

/** Parser messages (JSON.parse, saxes) can quote the payload, so they are never forwarded. */
function parseFhirPayload(rawText: string, isXml: boolean, fhirVersion: 'R4' | 'R5'): { resource: Record<string, unknown>; diagnostics: ValidationIssue[] } {
  let first: unknown;
  let diagnostics: ValidationIssue[] = [];
  try {
    const limits = { maxBytes: MAX_BODY_BYTES, maxRecords: 1 };
    const parsed = isXml ? parseFhirXml(rawText, limits, { fhirVersion }) : parseFhirJson(rawText, limits);
    first = parsed.resources[0];
    diagnostics = (parsed.diagnostics ?? []).map(d => ({
      severity: 'error', aspect: 'structural', code: XML_DIAGNOSTIC_CODES[d.code] ?? 'structural-xml-attribute-undefined',
      message: d.message, path: d.path,
    } as ValidationIssue));
  } catch { first = undefined; }
  if (!first || typeof first !== 'object' || Array.isArray(first)) throw new HttpFailure(400, 'structure', 'Unable to parse FHIR payload.');
  return { resource: first as Record<string, unknown>, diagnostics };
}

function mergeXmlDiagnostics(diagnostics: ValidationIssue[], issues: ValidationIssue[]): ValidationIssue[] {
  if (!diagnostics.length) return issues;
  const emptyPaths = new Set(diagnostics.filter(d => d.code === 'structural-xml-element-empty' && d.path).map(d => d.path));
  const filtered = emptyPaths.size ? issues.filter(i => !(i.code === 'structural-empty-object' && i.path && emptyPaths.has(i.path))) : issues;
  return [...diagnostics, ...filtered];
}

function capProfiles(profiles: readonly string[]): Array<string | undefined> {
  if (profiles.length > MAX_PROFILES) throw new HttpFailure(400, 'too-costly', `At most ${MAX_PROFILES} profiles may be requested.`);
  return profiles.length ? [...profiles] : [undefined];
}

function sanitizeFileName(name: string, index: number): string {
  const cleaned = [...name].filter(ch => (ch.codePointAt(0) ?? 0) >= 0x20 && !/[\u007f-\u009f\u2028\u2029]/.test(ch)).join('');
  return cleaned.trim().slice(0, 255) || `resource-${index + 1}.json`;
}

function buildEffectiveSettings(fhirVersion: 'R4' | 'R5', igs: Iterable<string>, allowExampleUrls: boolean): EngineValidationSettings {
  const base = fhirVersion === 'R5' ? DEFAULT_ENGINE_VALIDATION_SETTINGS_R5 : DEFAULT_ENGINE_VALIDATION_SETTINGS_R4;
  const existing = base.advisorRules ?? [];
  const advisorRules = allowExampleUrls && !existing.some(rule => rule.id === ALLOW_EXAMPLE_RULE_ID)
    ? [...existing, { id: ALLOW_EXAMPLE_RULE_ID, action: 'suppress' as const, enabled: true, priority: 950, match: { code: 'structural-example-url' }, reason: 'ONC Inferno validator wrapper enables -allow-example-urls by default' }]
    : existing;
  return {
    ...base,
    packageDownload: { versionPolicy: base.packageDownload?.versionPolicy ?? 'prefer-stable', approvedPackages: base.packageDownload?.approvedPackages ?? [],
      requireApproval: base.packageDownload?.requireApproval ?? false, autoDownload: false,
      pinnedVersions: { ...(base.packageDownload?.pinnedVersions ?? {}), ...buildPinnedVersions(igs) } },
    terminologyResolution: { ...(base.terminologyResolution ?? { strategy: 'local-only', servers: [] }), strategy: 'local-only' },
    advisorRules,
  };
}

async function handleValidatePost(params: {
  req: http.IncomingMessage; url: URL; validator: RecordsValidatorInstance; loadedIgs: ReadonlySet<string>;
  defaultFhirVersion: 'R4' | 'R5'; defaultAllowExampleUrls: boolean; sendJson: SendJson;
}): Promise<void> {
  const bodyText = await readRequestBody(params.req, MAX_BODY_BYTES);
  if (!bodyText.trim()) throw new HttpFailure(400, 'required', 'Empty validation body.');
  let envelope;
  try {
    envelope = parseInfernoValidationEnvelope(bodyText, parseSafePin);
  } catch (error) {
    const message = error instanceof Error && SAFE_ENVELOPE_MESSAGE.test(error.message) ? error.message : 'Malformed Inferno validation request.';
    throw new HttpFailure(400, 'invalid', message);
  }
  if (envelope) {
    if (envelope.files.length > MAX_FILES || envelope.igs.length > MAX_IGS) {
      throw new HttpFailure(400, 'too-costly', `At most ${MAX_FILES} files and ${MAX_IGS} IG pins may be supplied per request.`);
    }
    const profiles = capProfiles(envelope.profiles);
    const effective = buildEffectiveSettings(envelope.fhirVersion, new Set([...params.loadedIgs, ...envelope.igs]), envelope.allowExampleUrls ?? params.defaultAllowExampleUrls);
    const outcomes: Array<{ fileName: string; fileType: 'json' | 'xml'; issues: ValidationIssue[] }> = [];
    for (const [index, file] of envelope.files.entries()) {
      const { resource, diagnostics } = parseFhirPayload(file.fileContent, file.fileType === 'xml', envelope.fhirVersion);
      const issues: ValidationIssue[] = [];
      for (const profileUrl of profiles) issues.push(...await params.validator.validate(resource, profileUrl, envelope.fhirVersion, effective));
      outcomes.push({ fileName: sanitizeFileName(file.fileName, index), fileType: file.fileType, issues: mergeXmlDiagnostics(diagnostics, issues) });
    }
    // toInfernoValidationResponse always blanks fileInfo.fileContent (zero echo).
    params.sendJson(200, toInfernoValidationResponse(outcomes, envelope.sessionId), 'application/json');
    return;
  }

  const contentType = String(params.req.headers['content-type'] ?? '');
  const isXml = /xml/i.test(contentType) || (!/json/i.test(contentType) && bodyText.trimStart().startsWith('<'));
  const { resource, diagnostics } = parseFhirPayload(bodyText, isXml, params.defaultFhirVersion);
  const profiles = capProfiles(params.url.searchParams.getAll('profile').flatMap(p => p.split(',')).map(p => p.trim()).filter(Boolean));
  const effective = buildEffectiveSettings(params.defaultFhirVersion, params.loadedIgs, params.defaultAllowExampleUrls);
  const collected: ValidationIssue[] = [];
  for (const profileUrl of profiles) collected.push(...await params.validator.validate(resource, profileUrl, params.defaultFhirVersion, effective));
  const merged = mergeXmlDiagnostics(diagnostics, collected);
  params.sendJson(200, merged.length ? toOperationOutcome(merged) : outcome('information', 'informational', 'No validation issues detected.'));
}

async function handleLoadIg(req: http.IncomingMessage, url: URL, ctx: { cacheDir: string; loadedIgs: Set<string>; sendJson: SendJson }): Promise<void> {
  const igMatch = req.method === 'PUT' ? /^\/igs\/([^/]+)\/([^/]+)$/.exec(url.pathname) : null;
  let raw = '';
  try {
    raw = igMatch
      ? `${decodeURIComponent(igMatch[1])}#${decodeURIComponent(igMatch[2])}`
      : parseIgBodySpec(await readRequestBody(req, MAX_IG_BODY_BYTES), url.searchParams.get('ig'));
  } catch (error) {
    if (error instanceof HttpFailure) throw error;
    raw = ''; // Malformed percent-encoding.
  }
  const parsed = (() => { try { return parseSafePin(raw); } catch { throw new HttpFailure(400, 'invalid', 'Invalid or unsafe IG package pin.'); } })();
  // Local cache only: pins are never resolved to URLs, so there is no SSRF surface.
  const exists = ctx.loadedIgs.has(parsed.pin) || existsSync(path.join(ctx.cacheDir, parsed.pin)) || existsSync(path.join(ctx.cacheDir, `${parsed.id}-${parsed.version}`));
  if (!exists) throw new HttpFailure(404, 'not-found', `IG package '${parsed.pin}' not found in local cache.`);
  ctx.loadedIgs.add(parsed.pin);
  ctx.sendJson(200, { ...parsed, igs: collectLocalIgs(ctx.cacheDir, ctx.loadedIgs) }, 'application/json');
}

function sendEarly413(req: http.IncomingMessage, res: http.ServerResponse, body: unknown, contentType: string): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const socket = req.socket;
  let discarded = 0; let closed = false;
  const finalize = () => {
    if (closed) return;
    closed = true; clearTimeout(timer);
    req.off('data', onDiscard); req.off('end', finalize); socket?.off('close', finalize);
    if (!res.writableEnded) res.end();
    if (socket && !socket.destroyed) socket.destroy();
  };
  const onDiscard = (chunk: Buffer) => { discarded += chunk.length; if (discarded > 4 * 1024 * 1024) finalize(); };
  const timer = setTimeout(finalize, 250); timer.unref();
  req.on('data', onDiscard).once('end', finalize); socket?.once('close', finalize); req.resume();
  res.writeHead(413, { 'Content-Type': contentType, 'Content-Length': String(payload.length), 'Cache-Control': 'no-store', Connection: 'close' });
  res.write(payload);
}

export async function startStandaloneInfernoWrapperServer(options: InfernoWrapperServerOptions): Promise<http.Server> {
  const bundledProfilesPath = findBundledProfilesPath();
  const cacheDir = options.packageCacheDir ? path.resolve(options.packageCacheDir) : path.join(os.homedir(), '.fhir', 'packages');
  const loadedIgs = new Set<string>(options.initialIgs.map(ig => parseSafePin(ig).pin));
  const RecordsValidator = await getRecordsValidatorClass();
  const validator = new RecordsValidator({
    packageCachePath: cacheDir,
    bundledProfilesPath: bundledProfilesPath ?? undefined,
    terminologyPackageDirectories: Array.from(new Set([cacheDir, ...(bundledProfilesPath ? [bundledProfilesPath] : [])])),
    packageVersionPins: buildPinnedVersions(loadedIgs),
    enableCaching: true, autoDownload: false, preloadPackageInventory: false, prewarmProfileSource: false, strictMode: false, timeout: 30_000,
  });
  await validator.waitForInitialization();

  const server = http.createServer((req, res) => {
    const sendJson: SendJson = (status, body, contentType = 'application/fhir+json') => {
      if (res.headersSent) return;
      if (status === 413) { sendEarly413(req, res, body, contentType); return; }
      res.writeHead(status, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const route = async () => {
      // Fixed base: a hostile Host header must not be able to break URL parsing.
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/validator/version') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end('records-fhir-validator/0.15.1');
      } else if (req.method === 'GET' && url.pathname === '/igs') sendJson(200, collectLocalIgs(cacheDir, loadedIgs), 'application/json');
      else if (req.method === 'GET' && url.pathname === '/profiles') sendJson(200, collectProfiles(cacheDir, loadedIgs), 'application/json');
      else if ((req.method === 'PUT' && url.pathname.startsWith('/igs/')) || ((req.method === 'PUT' || req.method === 'POST') && url.pathname === '/igs')) {
        await handleLoadIg(req, url, { cacheDir, loadedIgs, sendJson });
      } else if (req.method === 'POST' && url.pathname === '/validate') {
        await handleValidatePost({ req, url, validator, loadedIgs, sendJson,
          defaultFhirVersion: options.fhirVersion, defaultAllowExampleUrls: options.allowExampleUrls !== false });
      } else sendJson(404, { error: 'Not found' }, 'application/json');
    };
    route().catch((error: unknown) => {
      // Fixed texts only: never echo payload fragments, parser messages or stack traces.
      const failure = error instanceof HttpFailure ? error : new HttpFailure(500, 'exception', 'Validation request failed.');
      sendJson(failure.statusCode, outcome(failure.statusCode >= 500 ? 'fatal' : 'error', failure.code, failure.message));
    });
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;

  await new Promise<void>(resolve => server.listen(options.port, options.host, resolve));
  return server;
}
export function registerServeInfernoWrapperCommand(program: Command): void {
  program.command('serve-inferno-wrapper')
    .description('Start a local ONC Inferno compatible fhir-validator-wrapper HTTP server (no database required)')
    .option('-p, --port <number>', 'Port to listen on', '4567').option('-H, --host <address>', 'Bind address', '127.0.0.1')
    .option('--ig <id#version>', 'Pre-register local IG pin (repeatable)', (val: string, prev: string[]) => [...prev, val], [] as string[])
    .option('--package-cache <dir>', 'Local FHIR package cache directory').option('--fhir-version <version>', 'FHIR version (R4 or R5)', 'R4')
    .option('--no-allow-example-urls', 'Disallow example.org / example.com URLs (default matches ONC Inferno -allow-example-urls true)')
    .action(async (opts: { port: string; host: string; ig: string[]; packageCache?: string; fhirVersion: string; allowExampleUrls: boolean }) => {
      const port = Number.parseInt(opts.port, 10);
      if (!Number.isFinite(port) || port < 0 || port > 65535) throw new Error(`Invalid port: ${opts.port}`);
      const fhirVersion = opts.fhirVersion.toUpperCase() === 'R5' ? 'R5' : 'R4';
      const server = await startStandaloneInfernoWrapperServer({
        port, host: opts.host, fhirVersion, initialIgs: opts.ig ?? [],
        packageCacheDir: opts.packageCache, allowExampleUrls: opts.allowExampleUrls,
      });
      const address = server.address();
      const boundPort = typeof address === 'object' && address ? address.port : port;
      console.log(`Records ONC Inferno validator wrapper listening on http://${opts.host}:${boundPort}`);
      if (!['127.0.0.1', 'localhost', '::1'].includes(opts.host)) {
        console.warn('Warning: the wrapper has no authentication; bind it to a non-loopback address only on a trusted network.');
      }
    });
}
