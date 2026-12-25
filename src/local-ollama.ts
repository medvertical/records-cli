import { createHash } from 'node:crypto';
import http from 'node:http';
import { issueObject } from './issue-analysis.js';
import type { IssueProposalAdapter, prepareIssueProposalRequest } from './issue-proposal-execution.js';

export const DEFAULT_LOCAL_OLLAMA_MODEL = 'qwen3.8:27b';

const ORIGINAL_GLOBAL_FETCH = globalThis.fetch;

async function loopbackHttpJson(
  url: string,
  body: string | undefined,
  signal: AbortSignal,
  maximum: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(body !== undefined ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
      },
      signal,
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        res.resume();
        reject(new Error(`Local model HTTP ${status}`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > maximum) {
          bytes.fill(0);
          res.destroy();
          reject(new Error('Local model response bound exceeded'));
          return;
        }
        chunks.push(bytes);
      });
      res.on('end', () => {
        const combined = Buffer.concat(chunks);
        try {
          resolve(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(combined)) as unknown);
        } catch (err) {
          reject(err);
        } finally {
          combined.fill(0);
          for (const b of chunks) b.fill(0);
        }
      });
      res.on('error', (err) => {
        for (const b of chunks) b.fill(0);
        reject(err);
      });
    });
    req.setTimeout(3_600_000);
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local model metadata');
  return value as Record<string, unknown>;
};

export function buildOllamaSystemPrompt(baseSystem: string, language: 'de' | 'en' = 'de'): string {
  if (language === 'en') {
    return `${baseSystem} Respond in English. Create exactly one concise investigation draft per finding group in input order (1 short title <=90 chars, 1 concise acceptance check <=140 chars). Use ruleContext, templateHints (.fsh.twig/.php), and known issue catalog entries as technical review hints and formulate concrete verification/source checks. carrierResourceTypes describes the carrier resource, not necessarily the affected embedded resource. Profiles and paths are routing hints; when locationIncomplete is true, clarify the exact affected sub-resource first. Without source proof, causeHypothesis remains null. Optional metadata, open slices, narratives, and unverified terminology are not automatically confirmed defects. Never mark findings valid/verified or suppress warnings. Do not invent source lines or clinical judgments.`;
  }
  return `${baseSystem} Antworte auf Deutsch. Erstelle genau einen kurzen Untersuchungsentwurf pro Befundgruppe in Eingangsreihenfolge (1 kurzer Titel <=90 Zeichen, 1 knapper Prüfschritt <=140 Zeichen). Beachte ruleContext, templateHints (.fsh.twig/.php) und bekannte Ticket-Hinweise als fachliche Prüfhinweise und formuliere konkrete Nachweis-/Quellenprüfungen. carrierResourceTypes beschreibt die Trägerressource, nicht zwingend die betroffene Unterressource. Profile und Pfade sind Zuordnungshinweise; bei locationIncomplete zuerst die genaue betroffene Unterressource klären. Ohne Quellbelege bleibt causeHypothesis immer null. Optionale Metadaten, offene Slices, Narrative und nicht verifizierte Terminologie sind keine automatisch bestätigten Datenfehler. Nie bloß als gültig/verifiziert markieren oder Warnungen unterdrücken. Erfinde keine Quellstellen oder klinischen Bewertungen.`;
}

async function responseJson(response: Response, maximum: number) {
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Local model HTTP ${response.status}`); }
  const chunks: Buffer[] = []; let size = 0;
  try {
    if (!response.body) throw new Error('Missing local model response');
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > maximum) { bytes.fill(0); throw new Error('Local model response bound exceeded'); }
      chunks.push(bytes);
    }
    const combined = Buffer.concat(chunks);
    try { return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(combined)) as unknown; }
    finally { combined.fill(0); }
  } finally { for (const bytes of chunks) bytes.fill(0); }
}

function responseSchema(
  request: ReturnType<typeof prepareIssueProposalRequest>,
  findings: Array<typeof request.input.findings[number] & { knownIssues?: Array<{ url: string }> }>,
  model: string,
) {
  const proposal = (finding: typeof findings[number]) => {
    const batchUrls = finding.knownIssues !== undefined
      ? [...new Set(finding.knownIssues.map(issue => issue.url).filter(url => request.input.allowedIssueUrls.includes(url)))]
      : request.input.allowedIssueUrls;
    const candidateIssueUrls = batchUrls.length > 0
      ? { type: 'array', maxItems: Math.min(5, batchUrls.length), uniqueItems: true, items: { type: 'string', enum: batchUrls } }
      : { const: [] };
    return { type: 'object', additionalProperties: false,
      properties: { title: { type: 'string' },
        findings: { type: 'array', minItems: 1, maxItems: 1, items: { const: finding.identity } },
        causeHypothesis: { type: 'null' },
        candidateIssueUrls,
        acceptanceCriteria: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string' } } },
      required: ['title', 'findings', 'causeHypothesis', 'candidateIssueUrls', 'acceptanceCriteria'] };
  };
  return { type: 'object', additionalProperties: false,
    properties: { schemaVersion: { const: 1 }, analysisDigest: { const: request.input.analysisDigest },
      generator: { const: { provider: 'ollama', model, promptVersion: request.promptVersion } },
      proposals: { type: 'array', prefixItems: findings.map(proposal), minItems: findings.length, maxItems: findings.length },
      deferredFindings: { const: [] } }, required: ['schemaVersion', 'analysisDigest', 'generator', 'proposals', 'deferredFindings'] };
}

export interface LocalOllamaAdapterOptions {
  endpoint: string;
  model?: string;
  expectedDigest?: string;
  language?: 'de' | 'en';
  templateHintsBySignature?: Readonly<Record<string, string[]>>;
  knownIssuesBySignature?: Readonly<Record<string, Array<{ number: number; url: string; title: string; state: string }>>>;
}

export async function createLocalOllamaAdapter(options: LocalOllamaAdapterOptions, fetchImpl = fetch) {
  const modelName = options.model ?? DEFAULT_LOCAL_OLLAMA_MODEL;
  const language = options.language ?? 'de';
  const endpoint = new URL(options.endpoint);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.pathname !== '/'
    || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(modelName) || /cloud/i.test(modelName)) throw new Error('A literal loopback endpoint and local model are required');
  async function call(route: string, value?: unknown, signal?: AbortSignal) {
    const useLongTimeoutHttp = fetchImpl === ORIGINAL_GLOBAL_FETCH && globalThis.fetch === ORIGINAL_GLOBAL_FETCH;
    const targetUrl = `${endpoint.origin}${route}`;
    const body = value === undefined ? undefined : JSON.stringify(value);
    const effectiveSignal = signal ?? AbortSignal.timeout(15_000);
    if (useLongTimeoutHttp) {
      return loopbackHttpJson(targetUrl, body, effectiveSignal, 1024 * 1024);
    }
    const response = await fetchImpl(targetUrl, {
      method: value === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: effectiveSignal,
    });
    return responseJson(response, 1024 * 1024);
  }
  async function modelIdentity(signal?: AbortSignal) {
    const result = object(await call('/api/tags', undefined, signal));
    if (!Array.isArray(result.models)) throw new Error('Local model inventory missing');
    const model = result.models.map(object).find(value => value.name === modelName);
    if (!model || typeof model.digest !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/.test(model.digest)
      || model.remote_host || model.remote_model || model.remoteHost || model.remoteModel) throw new Error('Installed local model digest required');
    return model.digest.replace(/^sha256:/, '');
  }
  const modelDigest = await modelIdentity();
  if (options.expectedDigest && options.expectedDigest.replace(/^sha256:/, '') !== modelDigest) throw new Error('Installed model digest changed');
  const details = object(await call('/api/show', { model: modelName }));
  if (details.remote_host || details.remote_model || !Array.isArray(details.capabilities) || !details.capabilities.includes('completion')) throw new Error('Local completion model required');
  const calls: Array<{ requestSha256: string; responseSha256: string; findings: number; evalTokens: number | null; wallMs: number }> = [];
  const adapter: IssueProposalAdapter = { provider: 'ollama', model: modelName, executionKind: 'local-provider', async invoke(request, signal) {
    if (await modelIdentity(signal) !== modelDigest) throw new Error('Local model changed before execution');
    const proposals: unknown[] = [], deferredFindings: unknown[] = [];
    const batchSize = 6;
    for (let offset = 0; offset < request.input.findings.length; offset += batchSize) {
      signal.throwIfAborted();
      const findings = request.input.findings.slice(offset, offset + batchSize).map(finding => {
        const templateHints = options.templateHintsBySignature?.[finding.identity.signature];
        const knownIssues = options.knownIssuesBySignature
          ? (options.knownIssuesBySignature[finding.identity.signature] ?? [])
          : undefined;
        return {
          ...finding,
          ...(templateHints?.length ? { templateHints } : {}),
          ...(knownIssues !== undefined ? { knownIssues } : {}),
        };
      });
      const schema = responseSchema(request, findings, modelName);
      const isLastBatch = offset + batchSize >= request.input.findings.length;
      const { allowedIssueUrls: _unusedCatalogUrls, ...baseEvidence } = request.input;
      const wire = { model: modelName, stream: false, think: false, keep_alive: isLastBatch ? 0 : '5m', format: schema,
        options: { temperature: 0, seed: 0, num_ctx: 8192, num_predict: 2048 }, messages: [
          { role: 'system', content: buildOllamaSystemPrompt(request.system, language) },
          { role: 'user', content: JSON.stringify({ evidence: { ...baseEvidence, findings } }) } ] };
      if (Buffer.byteLength(JSON.stringify(wire.messages)) > 24 * 1024) throw new Error('Local model context bound exceeded');
      const started = performance.now(), response = object(await call('/api/chat', wire, signal));
      const message = object(response.message);
      if (response.done !== true || response.done_reason !== 'stop' || response.model !== modelName
        || typeof message.content !== 'string' || (message.tool_calls && (!Array.isArray(message.tool_calls) || message.tool_calls.length))) throw new Error('Incomplete or unexpected local model response');
      const bytes = Buffer.from(message.content);
      try {
        if (bytes.length > 512 * 1024) throw new Error('Local proposal response bound exceeded');
        const result = issueObject(JSON.parse(bytes.toString('utf8')), ['schemaVersion', 'analysisDigest', 'generator', 'proposals', 'deferredFindings']);
        if (!Array.isArray(result.proposals) || !Array.isArray(result.deferredFindings)) throw new Error('Local proposal membership missing');
        const selected = [...result.proposals.flatMap(value => {
          const p = object(value); if (!Array.isArray(p.findings) || p.causeHypothesis !== null) throw new Error('Local finding membership or source-free cause is invalid'); return p.findings;
        }), ...result.deferredFindings.map(value => object(value).finding)];
        const identities = (items: unknown[]) => items.map(value => {
          const identity = issueObject(value, ['kind', 'signature']);
          return `${String(identity.kind)}|${String(identity.signature)}`;
        }).sort().join('\n');
        const generator = issueObject(result.generator, ['provider', 'model', 'promptVersion']);
        if (result.schemaVersion !== 1 || result.analysisDigest !== request.input.analysisDigest
          || generator.provider !== 'ollama' || generator.model !== modelName || generator.promptVersion !== request.promptVersion
          || identities(selected) !== identities(findings.map(finding => finding.identity))) throw new Error('Local model response does not account for its exact input batch');
        proposals.push(...result.proposals); deferredFindings.push(...result.deferredFindings);
        calls.push({ requestSha256: digest(Buffer.from(JSON.stringify(wire))), responseSha256: digest(bytes), findings: findings.length,
          evalTokens: typeof response.eval_count === 'number' ? response.eval_count : null, wallMs: performance.now() - started });
      } finally { bytes.fill(0); }
    }
    if (await modelIdentity(signal) !== modelDigest) throw new Error('Local model changed during execution');
    return Buffer.from(JSON.stringify({ schemaVersion: 1, analysisDigest: request.input.analysisDigest,
      generator: { provider: 'ollama', model: modelName, promptVersion: request.promptVersion }, proposals, deferredFindings }));
  } };
  return { ...adapter, localReceipt: () => ({ endpointOrigin: endpoint.origin, model: modelName, modelDigest, calls: [...calls],
    externalAiCalled: false, promptsStored: false, rawModelResponsesStored: false }) };
}
