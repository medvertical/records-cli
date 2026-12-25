import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { CLIError } from '../../errors.js';
import { findSynderaiTemplateHints, type SynderaiArtifactKind, type SynderaiTemplateHintSummary } from './synderai-templates.js';

export const AIDBOX_SYNDERAI_BASE_URL = 'https://bxcjjmescm.aidbox.app/fhir';
export const AIDBOX_CREATED_AT_EXTENSION_URL = 'https://fhir.aidbox.app/fhir/StructureDefinition/created-at';
export const PUBLICATION_TAG_SYSTEM = 'https://records.medvertical.com/fhir/CodeSystem/public-demo';
export const DATASET_TAG_SYSTEM = 'https://records.medvertical.com/fhir/CodeSystem/dataset';

const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024;
const MAX_DOCUMENTS = 5_000;
const TOKEN_PATTERN = /^[A-Za-z0-9._+-]{1,64}$/;
export type JsonObject = Record<string, unknown>;

export interface SynderaiInputBundle {
  file: string;
  datasetCode: string;
  datasetTag?: string;
  identifier: string;
  entries: number;
  sourceSha256: string;
}

export interface SynderaiUploadReceipt {
  datasetCode: string;
  identifierSha256: string;
  sourceContentSha256: string;
  taggedContentSha256: string;
  validatedInputSha256: string;
  resourceId: string;
  versionId: string | null;
  resourceIdentitySha256: string;
  outcome: 'created' | 'existing';
  existingPublicationTag?: string | null;
  readbackVerified: true;
}

export function assertValidTag(tag: string): string {
  if (typeof tag !== 'string' || !TOKEN_PATTERN.test(tag)) {
    throw CLIError.invalidInput(
      `Invalid --tag value: must match ${TOKEN_PATTERN.source} (1-64 characters: letters, digits, '.', '_', '+', '-').`,
    );
  }
  return tag;
}

export function asObject(value: unknown, label = 'Expected JSON object'): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw CLIError.invalidInput(label);
  return value as JsonObject;
}

export const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as JsonObject).filter(([, c]) => c !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export function normalizeBundleForHash(
  bundle: unknown,
  options: {
    omitAidboxCreatedAt?: boolean;
    omitTagMarkers?: Array<{ system: string; code: string }>;
    omitTagSystems?: string[];
  } = {},
): JsonObject {
  const copy = structuredClone(asObject(bundle, 'Expected a FHIR Bundle JSON object'));
  delete copy.id;
  if (copy.meta && typeof copy.meta === 'object' && !Array.isArray(copy.meta)) {
    const meta = { ...(copy.meta as JsonObject) };
    delete meta.versionId;
    delete meta.lastUpdated;
    if (options.omitAidboxCreatedAt && Array.isArray(meta.extension)) {
      const kept = (meta.extension as unknown[]).filter(ext => !ext || typeof ext !== 'object' || Array.isArray(ext)
        || (ext as { url?: unknown }).url !== AIDBOX_CREATED_AT_EXTENSION_URL);
      if (kept.length) meta.extension = kept;
      else delete meta.extension;
    }
    if ((options.omitTagMarkers?.length || options.omitTagSystems?.length) && Array.isArray(meta.tag)) {
      const keptTags = (meta.tag as unknown[]).filter(tag => {
        if (!tag || typeof tag !== 'object' || Array.isArray(tag)) return true;
        const { system, code } = tag as { system?: unknown; code?: unknown };
        if (options.omitTagSystems?.some(s => s === system)) return false;
        if (options.omitTagMarkers?.some(m => m.system === system && m.code === code)) return false;
        return true;
      });
      if (keptTags.length) meta.tag = keptTags;
      else delete meta.tag;
    }
    if (Object.keys(meta).length) copy.meta = meta;
    else delete copy.meta;
  }
  return copy;
}

const bundleContentHash = (bundle: unknown, options?: Parameters<typeof normalizeBundleForHash>[1]): string =>
  sha256(canonicalJson(normalizeBundleForHash(bundle, options)));

const stableResourceHash = (resource: unknown): string => sha256(canonicalJson(resource));

function withReleaseTags(bundle: JsonObject, markers: Array<{ system: string; code: string }>): JsonObject {
  const copy = normalizeBundleForHash(bundle);
  const meta = copy.meta && typeof copy.meta === 'object' && !Array.isArray(copy.meta) ? { ...(copy.meta as JsonObject) } : {};
  const tags = Array.isArray(meta.tag) ? [...(meta.tag as unknown[])] : [];
  for (const marker of markers) {
    if (!tags.some(t => t && typeof t === 'object' && (t as { system?: unknown }).system === marker.system && (t as { code?: unknown }).code === marker.code)) {
      tags.push({ ...marker });
    }
  }
  copy.meta = { ...meta, tag: tags };
  return copy;
}

export function assertSafeAidboxUrl(rawUrl: string): string {
  let target: URL;
  try { target = new URL(rawUrl); } catch { throw CLIError.invalidInput('Aidbox FHIR URL is not a valid URL.'); }
  const local = ['127.0.0.1', 'localhost'].includes(target.hostname);
  if (target.protocol !== 'https:' && !(local && target.protocol === 'http:')) throw CLIError.invalidInput('Aidbox FHIR URL must use HTTPS unless it is localhost.');
  if (target.username || target.password || target.search || target.hash) throw CLIError.invalidInput('Aidbox FHIR URL must not contain credentials, query parameters, or fragments.');
  const cleanPath = target.pathname.replace(/\/+$/, '');
  if (!cleanPath.endsWith('/fhir')) throw CLIError.invalidInput('Aidbox FHIR URL must end in /fhir.');
  const normalized = `${target.origin}${cleanPath}`;
  if (!local && normalized !== AIDBOX_SYNDERAI_BASE_URL) throw CLIError.invalidInput(`Remote Aidbox FHIR target must be ${AIDBOX_SYNDERAI_BASE_URL}.`);
  return normalized;
}

async function readRegularJson(filePath: string, maxBytes = MAX_DOCUMENT_BYTES): Promise<unknown> {
  const stats = await lstat(filePath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size > maxBytes) throw CLIError.invalidInput(`Input file must be a regular bounded JSON file: ${path.basename(filePath)}`);
  try { return JSON.parse((await readFile(filePath)).toString('utf8')) as unknown; }
  catch { throw CLIError.invalidInput(`File is not valid JSON: ${path.basename(filePath)}`); }
}

async function collectBundleFiles(dir: string, allJson: boolean): Promise<string[]> {
  const stats = await lstat(dir).catch(() => null);
  if (!stats?.isDirectory() || stats.isSymbolicLink()) throw CLIError.invalidInput(`Input directory does not exist or is not a directory: ${dir}`);
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter(e => e.isFile() && !e.isSymbolicLink() && e.name.toLowerCase().endsWith('.json') && (allJson || e.name.startsWith('Bundle-')))
    .map(e => path.join(dir, e.name)).sort();
  if (!files.length) throw CLIError.invalidInput(`No ${allJson ? '*.json' : 'Bundle-*.json'} files found in ${dir}`);
  if (files.length > MAX_DOCUMENTS) throw CLIError.invalidInput(`Input directory exceeds ${MAX_DOCUMENTS} bundle limit.`);
  return files;
}

function extractBundleInventory(value: unknown, file: string, datasetCode: string, datasetTag?: string): SynderaiInputBundle {
  const bundle = asObject(value, `Expected a FHIR Bundle in ${path.basename(file)}`);
  if (bundle.resourceType !== 'Bundle' || !Array.isArray(bundle.entry)) throw CLIError.invalidInput(`Expected a FHIR Bundle with entries in ${path.basename(file)}`);
  const idObj = bundle.identifier && typeof bundle.identifier === 'object' && !Array.isArray(bundle.identifier)
    ? bundle.identifier as { system?: unknown; value?: unknown } : undefined;
  const identifier = typeof idObj?.system === 'string' && idObj.system && typeof idObj?.value === 'string' && idObj.value
    ? `${idObj.system}|${idObj.value}`
    : typeof bundle.id === 'string' && bundle.id ? `urn:records:bundle-id|${bundle.id}` : `urn:records:file-sha256|${bundleContentHash(bundle)}`;
  return { file, datasetCode, ...(datasetTag ? { datasetTag } : {}), identifier, entries: bundle.entry.length, sourceSha256: bundleContentHash(bundle) };
}

export async function resolveSynderaiInputs(options: {
  artifact?: SynderaiArtifactKind; inputDir?: string; manifest?: string; allJson?: boolean; tag?: string;
}): Promise<{ publicationTag: string | null; bundles: SynderaiInputBundle[] }> {
  const validatedTag = options.tag !== undefined ? assertValidTag(options.tag) : undefined;
  if (options.manifest) {
    const manifestPath = path.resolve(options.manifest);
    const manifest = asObject(await readRegularJson(manifestPath, 1_048_576), 'Release manifest must be a JSON object');
    if (manifest.schemaVersion !== 1 || typeof manifest.publicationTag !== 'string' || !TOKEN_PATTERN.test(manifest.publicationTag)
      || !Array.isArray(manifest.datasets) || !manifest.datasets.length) {
      throw CLIError.invalidInput('Invalid release manifest: schemaVersion 1, valid publicationTag, and datasets are required.');
    }
    const root = path.dirname(manifestPath);
    const bundles: SynderaiInputBundle[] = [];
    for (const rawDataset of manifest.datasets) {
      const ds = asObject(rawDataset, 'Dataset entry must be an object');
      if (typeof ds.code !== 'string' || typeof ds.version !== 'string' || typeof ds.directory !== 'string') throw CLIError.invalidInput('Dataset entry requires code, version, and directory.');
      if (path.isAbsolute(ds.directory) || ds.directory.split(/[\\/]/).includes('..')) throw CLIError.invalidInput(`Dataset ${ds.code} directory must stay inside the manifest root.`);
      for (const file of await collectBundleFiles(path.resolve(root, ds.directory), true)) {
        bundles.push(extractBundleInventory(await readRegularJson(file), file, ds.code, `synderai-${ds.code}-${ds.version}`));
      }
    }
    return { publicationTag: validatedTag ?? manifest.publicationTag, bundles };
  }
  if (!options.artifact && !options.inputDir) throw CLIError.invalidInput('Provide an artifact (LAB, EPS, HDR), --input-dir, or --manifest.');
  const fallback = [path.resolve('RECENT-RESULTS', options.artifact ?? ''), path.resolve('..', 'RECENT-RESULTS', options.artifact ?? '')];
  const inputDir = options.inputDir ? path.resolve(options.inputDir) : fallback.find(d => existsSync(d)) ?? fallback[1];
  const bundles: SynderaiInputBundle[] = [];
  for (const file of await collectBundleFiles(inputDir, options.allJson === true)) {
    bundles.push(extractBundleInventory(await readRegularJson(file), file, (options.artifact ?? 'custom').toLowerCase()));
  }
  return { publicationTag: validatedTag ?? null, bundles };
}

async function fetchAidboxToken(baseUrl: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<string> {
  const clientId = env.AIDBOX_SEED_CLIENT_ID?.trim();
  const clientSecret = env.AIDBOX_SEED_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw CLIError.invalidInput('Aidbox upload requires AIDBOX_SEED_CLIENT_ID and AIDBOX_SEED_CLIENT_SECRET.', 'Set AIDBOX_SEED_CLIENT_ID and AIDBOX_SEED_CLIENT_SECRET in your environment.');
  }
  const response = await fetchImpl(`${new URL(baseUrl).origin}/auth/token`, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: env.AIDBOX_SEED_SCOPE?.trim() || 'system/*.read system/*.write' }),
  });
  const body = (await response.json().catch(() => ({}))) as { access_token?: unknown };
  if (!response.ok || typeof body.access_token !== 'string' || !body.access_token) throw CLIError.serverError(`Aidbox token request failed (${response.status}).`);
  return body.access_token;
}

export async function uploadBundlesToAidbox(
  bundles: readonly SynderaiInputBundle[], publicationTag: string,
  options: {
    baseUrl: string; uploadMethod: 'conditional-post' | 'put'; env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch; onReceipt?: (receipt: SynderaiUploadReceipt) => void;
  },
): Promise<SynderaiUploadReceipt[]> {
  assertValidTag(publicationTag);
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = assertSafeAidboxUrl(options.baseUrl);
  const token = await fetchAidboxToken(baseUrl, options.env ?? process.env, fetchImpl);
  const capRes = await fetchImpl(`${baseUrl}/metadata?_format=json`, { redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/fhir+json' } });
  const cap = (await capRes.json().catch(() => ({}))) as { fhirVersion?: unknown };
  if (!capRes.ok || cap.fhirVersion !== '4.0.1') throw CLIError.serverError(`Aidbox capability check failed (HTTP ${capRes.status}).`);

  const receipts: SynderaiUploadReceipt[] = [];
  for (const item of bundles) {
    const markers = [{ system: PUBLICATION_TAG_SYSTEM, code: publicationTag }, ...(item.datasetTag ? [{ system: DATASET_TAG_SYSTEM, code: item.datasetTag }] : [])];
    const sourceBundle = asObject(await readRegularJson(item.file));
    const taggedBody = withReleaseTags(sourceBundle, markers);
    const expectedTaggedHash = bundleContentHash(taggedBody);
    const putId = options.uploadMethod === 'put' ? `synderai-${sha256(item.identifier).slice(0, 48)}` : undefined;
    const writeRes = await fetchImpl(putId ? `${baseUrl}/Bundle/${encodeURIComponent(putId)}` : `${baseUrl}/Bundle`, {
      method: putId ? 'PUT' : 'POST', redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`, 'Content-Type': 'application/fhir+json', Accept: 'application/fhir+json',
        Prefer: 'return=representation', ...(putId ? {} : { 'If-None-Exist': `identifier=${encodeURIComponent(item.identifier)}` }),
      },
      body: JSON.stringify(putId ? { ...taggedBody, id: putId } : taggedBody),
    });
    if (!writeRes.ok) { await writeRes.body?.cancel().catch(() => undefined); throw CLIError.serverError(`Aidbox Bundle upload failed with HTTP ${writeRes.status}.`); }
    const written = (await writeRes.json().catch(() => null)) as JsonObject | null;
    const resourceId = typeof written?.id === 'string' ? written.id : putId;
    if (!resourceId || !/^[A-Za-z0-9.-]{1,64}$/.test(resourceId)) throw CLIError.serverError('Aidbox did not return a valid Bundle id.');
    const readRes = await fetchImpl(`${baseUrl}/Bundle/${encodeURIComponent(resourceId)}`, { redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/fhir+json' } });
    if (!readRes.ok) { await readRes.body?.cancel().catch(() => undefined); throw CLIError.serverError(`Aidbox readback failed with HTTP ${readRes.status}.`); }
    const readback = asObject(await readRes.json());
    const taggedReadbackHash = bundleContentHash(readback, { omitAidboxCreatedAt: true });
    const meta = readback.meta && typeof readback.meta === 'object' && !Array.isArray(readback.meta)
      ? readback.meta as { versionId?: unknown; tag?: unknown }
      : {};
    const existingConditionalPost = options.uploadMethod === 'conditional-post' && writeRes.status === 200;
    let existingPublicationTag: string | null | undefined;
    if (existingConditionalPost) {
      const existingSourceHash = bundleContentHash(readback, { omitAidboxCreatedAt: true, omitTagSystems: [PUBLICATION_TAG_SYSTEM, DATASET_TAG_SYSTEM] });
      const expectedSourceHash = bundleContentHash(sourceBundle, { omitTagSystems: [PUBLICATION_TAG_SYSTEM, DATASET_TAG_SYSTEM] });
      if (existingSourceHash !== expectedSourceHash) throw CLIError.serverError('Aidbox readback source SHA-256 mismatch for existing Bundle.');
      const pubTag = Array.isArray(meta.tag)
        ? (meta.tag as unknown[]).find((t): t is { system?: unknown; code?: string } =>
          Boolean(t && typeof t === 'object' && !Array.isArray(t) && (t as { system?: unknown }).system === PUBLICATION_TAG_SYSTEM && typeof (t as { code?: unknown }).code === 'string'))
        : undefined;
      existingPublicationTag = pubTag?.code ?? null;
    } else {
      if (taggedReadbackHash !== expectedTaggedHash) throw CLIError.serverError('Aidbox readback SHA-256 mismatch after upload.');
      if (bundleContentHash(readback, { omitAidboxCreatedAt: true, omitTagMarkers: markers }) !== item.sourceSha256) throw CLIError.serverError('Aidbox readback source SHA-256 mismatch.');
    }
    const receipt: SynderaiUploadReceipt = {
      datasetCode: item.datasetCode, identifierSha256: sha256(item.identifier), sourceContentSha256: item.sourceSha256,
      taggedContentSha256: taggedReadbackHash, validatedInputSha256: stableResourceHash(readback), resourceId,
      versionId: typeof meta.versionId === 'string' ? meta.versionId : null, resourceIdentitySha256: sha256(`Bundle/${resourceId}`),
      outcome: writeRes.status === 201 ? 'created' : 'existing',
      ...(existingPublicationTag !== undefined ? { existingPublicationTag } : {}),
      readbackVerified: true,
    };
    receipts.push(receipt);
    options.onReceipt?.(receipt);
  }
  return receipts;
}

export async function cleanupCreatedAidboxBundles(
  receipts: readonly SynderaiUploadReceipt[],
  options: { baseUrl: string; env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch },
): Promise<{ eligible: number; deleted: number; existingPreserved: number }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const baseUrl = assertSafeAidboxUrl(options.baseUrl);
  const eligible = receipts.filter(r => r.outcome === 'created');
  if (!eligible.length) return { eligible: 0, deleted: 0, existingPreserved: receipts.length };
  const token = await fetchAidboxToken(baseUrl, options.env ?? process.env, fetchImpl);
  for (const item of eligible) {
    if (!item.versionId) throw CLIError.serverError('Owned Aidbox cleanup requires a versionId precondition.');
    const readRes = await fetchImpl(`${baseUrl}/Bundle/${encodeURIComponent(item.resourceId)}`, { redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/fhir+json' } });
    if (!readRes.ok) { await readRes.body?.cancel().catch(() => undefined); throw CLIError.serverError('Owned Aidbox Bundle readback unavailable before cleanup.'); }
    if (stableResourceHash(await readRes.json()) !== item.validatedInputSha256) throw CLIError.serverError('Owned Aidbox Bundle changed since upload; cleanup refused.');
  }
  let deleted = 0;
  for (const item of eligible) {
    const delRes = await fetchImpl(`${baseUrl}/Bundle/${encodeURIComponent(item.resourceId)}`, { method: 'DELETE', redirect: 'error', headers: { Authorization: `Bearer ${token}`, 'If-Match': `W/"${item.versionId}"` } });
    await delRes.body?.cancel().catch(() => undefined);
    if (!delRes.ok) throw CLIError.serverError(`Owned Aidbox cleanup DELETE failed (${delRes.status}).`);
    const absentRes = await fetchImpl(`${baseUrl}/Bundle/${encodeURIComponent(item.resourceId)}`, { redirect: 'error', headers: { Authorization: `Bearer ${token}`, Accept: 'application/fhir+json' } });
    await absentRes.body?.cancel().catch(() => undefined);
    if (![404, 410].includes(absentRes.status)) throw CLIError.serverError('Owned Aidbox Bundle deletion absence could not be confirmed.');
    deleted += 1;
  }
  return { eligible: eligible.length, deleted, existingPreserved: receipts.length - eligible.length };
}

export function buildTemplateHintsFromFindings(findingsPath: string | null, artifact?: SynderaiArtifactKind): {
  confidence: 'candidate'; origin: 'public-source'; rootCauseConfirmed: false; templates: string[]; getters: string[]; sections: string[];
  byCode: Array<{ code: string; path?: string; hints: SynderaiTemplateHintSummary }>;
} {
  const byCode: Array<{ code: string; path?: string; hints: SynderaiTemplateHintSummary }> = [];
  const seen = new Set<string>();
  if (findingsPath && existsSync(findingsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(findingsPath, 'utf8')) as {
        issues?: Array<{ code?: string | null; canonicalPath?: string | null; resourceType?: string | null; profile?: string | null }>;
        groups?: Array<{ code?: string | null; canonicalPath?: string | null; resourceType?: string | null; profile?: string | null }>;
      };
      for (const item of [...(parsed.issues ?? []), ...(parsed.groups ?? [])]) {
        const code = item.code || 'unknown-rule';
        const pathValue = item.canonicalPath ?? undefined;
        const key = `${code}|${pathValue ?? ''}|${item.resourceType ?? ''}|${item.profile ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const hints = findSynderaiTemplateHints({ profile: item.profile ?? undefined, resourceType: item.resourceType ?? undefined, path: pathValue, artifact });
        if (hints) byCode.push({ code, ...(pathValue ? { path: pathValue } : {}), hints });
        if (byCode.length >= 100) break;
      }
    } catch { /* Findings export may be absent or unparseable. */ }
  }
  if (!byCode.length && artifact) {
    const fallback = findSynderaiTemplateHints({ artifact, resourceType: 'Bundle', profile: artifact === 'EPS' ? 'Bundle-eu-eps' : artifact === 'LAB' ? 'Bundle-eu-lab' : 'Bundle-eu-hdr' });
    if (fallback) byCode.push({ code: 'release-bundle', hints: fallback });
  }
  return {
    confidence: 'candidate', origin: 'public-source', rootCauseConfirmed: false,
    templates: [...new Set(byCode.flatMap(e => e.hints.templates))].sort(),
    getters: [...new Set(byCode.flatMap(e => e.hints.getters))].sort(),
    sections: [...new Set(byCode.flatMap(e => e.hints.sections))].sort(),
    byCode,
  };
}
