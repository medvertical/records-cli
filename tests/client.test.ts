import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RecordsClient } from '../src/client.js';
import { CLIError } from '../src/errors.js';
import type { GlobalOptions } from '../src/types.js';

const defaultOptions: GlobalOptions = {
  apiUrl: 'http://localhost:3000/api',
  environment: 'prod',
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
    expect(url).toBe('http://localhost:3000/api/api/health');
    expect(result).toEqual({ status: 'ok' });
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
});
