import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { RecordsClient } from "../src/client.js";
import { CLIError } from "../src/errors.js";
import type { GlobalOptions } from "../src/types.js";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createLocalOllamaAdapter } from "../src/local-ollama.js";
import { executeIssueProposalAdapter } from "../src/issue-proposal-execution.js";
import { prepare } from "./issue-proposal-fixtures.js";

describe("client", () => {
const defaultOptions: GlobalOptions = {
  apiUrl: 'http://localhost:3000/api',
  json: false,
  quiet: false,
  verbose: false,
  noColor: false,
  timeout: 5000,
  // PRD §5.5: retryAttempts=0 keeps unit tests deterministic — any failing
  // fetch mock should surface immediately instead of being retried 3×.
  retryAttempts: 0,
};

describe('RecordsClient', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should make GET requests with correct URL', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ status: 'ok' }),
    });

    const client = new RecordsClient(defaultOptions);
    const result = await client.get('/api/health');

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url] = fetchSpy.mock.calls[0];
    expect(url).toBe('http://localhost:3000/api/health');
    expect(result).toEqual({ status: 'ok' });
  });

  it('keeps root deployment URLs backward compatible with /api command paths', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: () => Promise.resolve({ status: 'ok' }) });
    const client = new RecordsClient({ ...defaultOptions, apiUrl: 'https://records.example.com/' });

    await client.get('/api/health');

    expect(fetchSpy.mock.calls[0][0]).toBe('https://records.example.com/api/health');
  });

  it('deduplicates /api behind a deployment subpath', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: () => Promise.resolve({ status: 'ok' }) });
    const client = new RecordsClient({ ...defaultOptions, apiUrl: 'https://example.com/records/api/' });

    await client.get('/api/health');

    expect(fetchSpy.mock.calls[0][0]).toBe('https://example.com/records/api/health');
  });

  it('should append query params', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ runs: [] }),
    });

    const client = new RecordsClient(defaultOptions);
    await client.get('/api/validation/runs', { serverId: 1, limit: 10 });

    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('serverId=1');
    expect(url).toContain('limit=10');
  });

  it('should skip undefined params', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    });

    const client = new RecordsClient(defaultOptions);
    await client.get('/api/test', { a: 'yes', b: undefined });

    const [url] = fetchSpy.mock.calls[0];
    expect(url).toContain('a=yes');
    expect(url).not.toContain('b=');
  });

  it('should set auth header when token provided', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({}),
    });

    const client = new RecordsClient({ ...defaultOptions, authToken: 'my-token' });
    await client.get('/api/health');

    const [, requestInit] = fetchSpy.mock.calls[0];
    expect(requestInit.headers.Authorization).toBe('Bearer my-token');
  });

  it('should throw CLIError on 404', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 404,
      text: () => Promise.resolve('{"message": "Not found"}'),
    });

    const client = new RecordsClient(defaultOptions);
    await expect(client.get('/api/servers/99')).rejects.toThrow(CLIError);

    try {
      await client.get('/api/servers/99');
    } catch (e) {
      expect(e).toBeInstanceOf(CLIError);
      expect((e as CLIError).code).toBe('NOT_FOUND');
    }
  });

  it('should throw CLIError on 401', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 401,
      text: () => Promise.resolve('{"message": "Unauthorized"}'),
    });

    const client = new RecordsClient(defaultOptions);
    await expect(client.get('/api/health')).rejects.toThrow(CLIError);

    try {
      await client.get('/api/health');
    } catch (e) {
      expect((e as CLIError).code).toBe('AUTH_ERROR');
    }
  });

  it('never reflects an upstream error body in CLI errors', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('Patient/123 https://secret.example token=abc'),
    });
    const client = new RecordsClient(defaultOptions);
    await expect(client.get('/api/health')).rejects.toMatchObject({
      code: 'SERVER_ERROR',
      message: 'Records server error (500)',
    });
  });

  it('reports only a safe structured Records error code for 4xx diagnostics', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 409,
      text: () => Promise.resolve(JSON.stringify({
        code: 'RUN_RESOURCE_SCOPE_MISMATCH',
        error: 'Patient/secret-id',
      })),
    });
    const client = new RecordsClient(defaultOptions);

    await expect(client.get('/api/validation/runs/2/compare/1')).rejects.toMatchObject({
      code: 'UNKNOWN',
      message: 'Records request failed (409) [RUN_RESOURCE_SCOPE_MISMATCH]',
    });
  });

  it('rejects credentials and query values in the API base URL', () => {
    expect(() => new RecordsClient({
      ...defaultOptions,
      apiUrl: 'https://user:secret@records.example/api?token=abc',
    })).toThrow('must not contain credentials');
  });

  it('requires HTTPS except for loopback development URLs', () => {
    expect(() => new RecordsClient({
      ...defaultOptions,
      apiUrl: 'http://records.example.com/api',
    })).toThrow('must use HTTPS');
    expect(() => new RecordsClient({
      ...defaultOptions,
      apiUrl: 'http://127.0.0.1:3000/api',
    })).not.toThrow();
  });

  it('omits query values from verbose request diagnostics', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: () => Promise.resolve({}) });
    const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client = new RecordsClient({ ...defaultOptions, verbose: true });
    await client.get('/api/test', { search: 'Patient/secret' });
    expect(diagnostics).toHaveBeenCalledWith('[debug] GET http://localhost:3000/api/test');
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('Patient/secret');
  });

  it('should make POST requests with body', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ success: true }),
    });

    const client = new RecordsClient(defaultOptions);
    await client.post('/api/servers', { name: 'Test', url: 'http://fhir.example.com' });

    const [, requestInit] = fetchSpy.mock.calls[0];
    expect(requestInit.method).toBe('POST');
    expect(JSON.parse(requestInit.body)).toEqual({ name: 'Test', url: 'http://fhir.example.com' });
  });

  it('adds per-request headers without dropping authentication', async () => {
    fetchSpy.mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: true }) });
    const client = new RecordsClient({ ...defaultOptions, authToken: 'records_pro_test' });

    await client.post('/api/validation/runs', { serverId: 7 }, { 'Idempotency-Key': 'release-123' });

    const [, requestInit] = fetchSpy.mock.calls[0];
    expect(requestInit.headers).toMatchObject({
      Authorization: 'Bearer records_pro_test',
      'Idempotency-Key': 'release-123',
    });
  });

  it.each([
    () => new Response('{"reportId":"cut', { status: 201 }),
    () => new Response(null, { status: 502 }),
  ])('does not resubmit a report request when its result is uncertain', async response => {
    fetchSpy.mockResolvedValueOnce(response()).mockResolvedValueOnce(Response.json({ reportId: 'second' }));
    const client = new RecordsClient({ ...defaultOptions, retryAttempts: 1 });
    await expect(client.post('/api/validation/runs/7/evidence-report')).rejects.toMatchObject({
      message: 'Records did not confirm the result of the operation.',
    });
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('can retry a run start with the same server-enforced key', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 503 })).mockResolvedValueOnce(Response.json({ run: { id: 7 } }));
    const client = new RecordsClient({ ...defaultOptions, retryAttempts: 1 });
    await expect(client.post('/api/validation/runs', { serverId: 7 }, { 'Idempotency-Key': 'release-7' }))
      .resolves.toEqual({ run: { id: 7 } });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[0]?.[1].headers).toEqual(fetchSpy.mock.calls[1]?.[1].headers);
  });
});
});
describe("client-case-transfer", () => {
let server: Server | undefined;
afterEach(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks();
  if (server) { const closing = new Promise<void>(resolve => server!.close(() => resolve())); server.closeAllConnections(); await closing; server = undefined; } });
function client(retryAttempts = 0, timeout = 5000, apiUrl = 'https://records.example.test/api') {
  return new RecordsClient({ apiUrl, retryAttempts, timeout, authToken: 'synthetic-token', json: true, quiet: true, verbose: false, noColor: true });
}
describe('RecordsClient streamed case metadata', () => {
  it('reconstructs the entire streamed body on a gateway retry and binds auth and redirects to the configured origin', async () => {
    const observed: string[] = []; const bodies: BodyInit[] = []; let factories = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('https://records.example.test/api/validation/runs/assess-generator-cases');
      expect(init.redirect).toBe('error'); expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-token');
      expect(new Headers(init.headers).get('Content-Type')).toBe('application/x-ndjson'); bodies.push(init.body!);
      observed.push(await new Response(init.body).text());
      return new Response(observed.length === 1 ? 'gateway' : '{"ok":true}', { status: observed.length === 1 ? 502 : 200 });
    }));
    expect(await client(1).postNdjson('/api/validation/runs/assess-generator-cases', () => { factories++; return ['first\n', 'last\n']; })).toEqual({ ok: true });
    expect(observed).toEqual(['first\nlast\n', 'first\nlast\n']); expect(factories).toBe(2); expect(bodies[0]).not.toBe(bodies[1]);
  });
  it.each(['invalid-json', 'invalid-utf8', 'oversized'] as const)('refuses a %s response and cancels the response stream', async defect => {
    const cancelled = vi.fn(); const bytes = defect === 'oversized' ? new Uint8Array(64 * 1024 * 1024 + 1)
      : defect === 'invalid-utf8' ? new Uint8Array([255]) : new TextEncoder().encode('{');
    const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); if (defect !== 'oversized') controller.close(); }, cancel: cancelled });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream)));
    await expect(client().postNdjson('/api/assessment', () => ['start\n'])).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    if (defect === 'oversized') expect(cancelled).toHaveBeenCalledOnce(); expect(stream.locked).toBe(false);
  });
  it('shares the response body deadline after a complete HTTP upload', async () => {
    server = createServer(async (req, res) => { for await (const chunk of req) expect(chunk.byteLength).toBeGreaterThan(0);
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{'); });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    await expect(client(0, 500, `http://127.0.0.1:${address.port}/api`).postNdjson('/api/assessment', () => ['start\n']))
      .rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});
});
describe("client-stream", () => {
let server: Server | undefined;

afterEach(async () => {
  if (!server) return;
  const closing = new Promise<void>(resolve => server!.close(() => resolve()));
  server.closeAllConnections();
  await closing;
  server = undefined;
});

describe('RecordsClient complete-response deadlines', () => {
  it.each([
    ['JSON', 200], ['binary', 200], ['JSON error', 400], ['binary error', 400],
  ] as const)('aborts a %s body stalled after headers', async (mode, status) => {
    let sentHeaders = false;
    let closed = false;
    server = createServer((_request, response) => {
      response.on('close', () => { closed = true; });
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.write('{');
      sentHeaders = true;
    });
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
    const client = new RecordsClient({
      apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      timeout: 500, retryAttempts: 0, json: false, quiet: false, verbose: false, noColor: true,
    });

    const started = performance.now();
    const request = mode.startsWith('binary') ? client.getBinary('/api/report') : client.get('/api/report');
    await expect(request).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(sentHeaders).toBe(true);
    expect(performance.now() - started).toBeLessThan(4_000);
    await expect.poll(() => closed).toBe(true);
  }, 5_000);
});
});
describe("local-ollama", () => {
function localFixture(options: { remote?: boolean; incomplete?: boolean; extra?: boolean; duplicate?: boolean } = {}) {
  const requests: Array<{ path: string; body: Record<string, any> | null }> = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(url)); expect(target.origin).toBe('http://127.0.0.1:11435'); expect(init?.redirect).toBe('error');
    const body = init?.body ? JSON.parse(String(init.body)) : null; requests.push({ path: target.pathname, body });
    if (target.pathname === '/api/tags') return Response.json({ models: [{ name: 'qwen3:4b', digest: 'a'.repeat(64), ...(options.remote ? { remote_host: 'cloud.invalid' } : {}) }] });
    if (target.pathname === '/api/show') return Response.json({ capabilities: ['completion', 'thinking'] });
    const schema = body.format;
    expect(body).toMatchObject({ stream: false, think: false, keep_alive: 0, options: { num_ctx: 8192, temperature: 0 } });
    expect(body).not.toHaveProperty('tools');
    const value = { schemaVersion: 1, analysisDigest: schema.properties.analysisDigest.const, generator: schema.properties.generator.const,
      proposals: schema.properties.proposals.prefixItems.map((item: Record<string, any>) => ({ title: 'Prüfgrundlage untersuchen',
        findings: [item.properties.findings.items.const], causeHypothesis: null, candidateIssueUrls: [], acceptanceCriteria: ['Die Quelle und die Regel prüfen.'] })),
      deferredFindings: [], ...(options.extra ? { approved: true } : {}) };
    if (options.duplicate) value.proposals[1].findings = value.proposals[0].findings;
    return Response.json({ model: 'qwen3:4b', done: true, done_reason: options.incomplete ? 'length' : 'stop',
      message: { content: JSON.stringify(value), tool_calls: [] }, eval_count: 100 });
  };
  return { fetcher: fetcher as typeof fetch, requests };
}
describe('local Ollama structured proposal boundary', () => {
  it('uses only literal loopback, pinned local model bytes, bounded JSON and complete accounted proposals', async () => {
    const f = localFixture(), adapter = await createLocalOllamaAdapter({ endpoint: 'http://127.0.0.1:11435', model: 'qwen3:4b', expectedDigest: `sha256:${'a'.repeat(64)}` }, f.fetcher);
    const result = await executeIssueProposalAdapter(prepare(), adapter);
    expect(result.packet.coverage.completeAccounting).toBe(true); expect(result.execution).toMatchObject({ executionKind: 'local-provider', externalAiCalled: false });
    expect(adapter.localReceipt()).toMatchObject({ modelDigest: 'a'.repeat(64), promptsStored: false, rawModelResponsesStored: false });
    expect(JSON.stringify(f.requests)).not.toContain('sampleResourceRefs');
  });
  it.each(['https://api.example.com', 'http://localhost:11435', 'http://127.0.0.1:11435/proxy', 'http://user:secret@127.0.0.1:11435'])('rejects %s before contacting it', async endpoint => {
    const f = localFixture(); await expect(createLocalOllamaAdapter({ endpoint, model: 'qwen3:4b' }, f.fetcher)).rejects.toThrow('loopback'); expect(f.requests).toEqual([]);
  });
  it('rejects a cloud model hidden behind a local endpoint and a changed pin', async () => {
    await expect(createLocalOllamaAdapter({ endpoint: 'http://127.0.0.1:11435', model: 'qwen3:4b' }, localFixture({ remote: true }).fetcher)).rejects.toThrow('local model digest');
    await expect(createLocalOllamaAdapter({ endpoint: 'http://127.0.0.1:11435', model: 'qwen3:4b', expectedDigest: 'b'.repeat(64) }, localFixture().fetcher)).rejects.toThrow('digest changed');
  });
  it.each([{ incomplete: true }, { extra: true }, { duplicate: true }])('refuses partial or unsupported responses %j', async defect => {
    const adapter = await createLocalOllamaAdapter({ endpoint: 'http://127.0.0.1:11435', model: 'qwen3:4b' }, localFixture(defect).fetcher);
    await expect(executeIssueProposalAdapter(prepare(), adapter)).rejects.toThrow('execution failed');
  });
  it('defaults to qwen3.8:27b with bilingual prompt support', async () => {
    const requests: Array<{ body: Record<string, any> | null }> = [];
    const fetcher: typeof fetch = async (url, init) => {
      const target = new URL(String(url));
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({ body });
      if (target.pathname === '/api/tags') return Response.json({ models: [{ name: 'qwen3.8:27b', digest: 'c'.repeat(64) }] });
      if (target.pathname === '/api/show') return Response.json({ capabilities: ['completion'] });
      const schema = body.format;
      const value = {
        schemaVersion: 1,
        analysisDigest: schema.properties.analysisDigest.const,
        generator: schema.properties.generator.const,
        proposals: schema.properties.proposals.prefixItems.map((item: Record<string, any>) => ({
          title: 'Investigate source template',
          findings: [item.properties.findings.items.const],
          causeHypothesis: null,
          candidateIssueUrls: ['https://github.com/example/synthetic/issues/128'],
          acceptanceCriteria: ['Verify candidate .fsh.twig template.'],
        })),
        deferredFindings: [],
      };
      return Response.json({ model: 'qwen3.8:27b', done: true, done_reason: 'stop', message: { content: JSON.stringify(value), tool_calls: [] } });
    };
    const adapter = await createLocalOllamaAdapter({ endpoint: 'http://127.0.0.1:11435', language: 'en' }, fetcher);
    const result = await executeIssueProposalAdapter(prepare(), adapter);
    expect(adapter.model).toBe('qwen3.8:27b');
    expect(result.packet.proposals[0].candidateIssueUrls).toEqual(['https://github.com/example/synthetic/issues/128']);
    const chatRequest = requests.find(r => r.body?.messages);
    expect(chatRequest?.body?.messages[0].content).toContain('Respond in English');
  });
});
});
