import { Readable } from 'node:stream';
import type { GlobalOptions } from './types.js';
import { CLIError } from './errors.js';

export class RecordsClient {
  private baseUrl: string;
  private timeout: number;
  private authToken?: string;
  private verbose: boolean;
  private maxRetries: number;

  constructor(options: GlobalOptions) {
    this.baseUrl = normalizeApiBaseUrl(options.apiUrl);
    this.timeout = options.timeout;
    this.authToken = options.authToken;
    this.verbose = options.verbose;
    // PRD §5.5: retry count is configurable via `retryAttempts` in
    // .recordsrc, RECORDS_RETRY_ATTEMPTS env var, or `--retry-attempts` flag.
    this.maxRetries = Math.max(0, options.retryAttempts);
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };
    if (this.authToken) {
      headers['Authorization'] = `Bearer ${this.authToken}`;
    }
    return headers;
  }

  private buildUrl(path: string): URL {
    const url = new URL(this.baseUrl);
    const requested = new URL(path, 'http://records.invalid');
    const basePath = url.pathname.replace(/\/+$/, '');
    const requestedPath = requested.pathname;
    const baseAlreadyIncludesApi = basePath === '/api' || basePath.endsWith('/api');
    const pathStartsWithApi = requestedPath === '/api' || requestedPath.startsWith('/api/');
    const suffix = baseAlreadyIncludesApi && pathStartsWithApi
      ? requestedPath.slice('/api'.length)
      : requestedPath;
    url.pathname = `${basePath}${suffix}` || '/';
    url.search = requested.search;
    url.hash = '';
    return url;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    params?: Record<string, string | number | boolean | undefined>,
    headers?: Record<string, string>,
  ): Promise<T> {
    const url = this.buildUrl(path);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    if (this.verbose) {
      console.error(`[debug] ${method} ${url.origin}${url.pathname}`);
    }

    const keyedRunStart = method === 'POST' && ['/api/validation/runs', '/api/validation/runs/'].includes(new URL(path, url).pathname)
      && Object.entries(headers ?? {}).some(([name, value]) => name.toLowerCase() === 'idempotency-key' && value.trim());
    return this.executeRequest<T>(url, {
      method,
      headers: { ...this.buildHeaders(), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }, response => response.json() as Promise<T>, method === 'GET' || keyedRunStart);
  }

  private async executeRequest<T>(
    url: URL,
    init: RequestInit | (() => RequestInit),
    readBody: (response: Response) => Promise<T>,
    retryable = true,
  ): Promise<T> {
    let lastError: unknown;
    const retryLimit = retryable ? this.maxRetries : 0;
    for (let attempt = 0; attempt <= retryLimit; attempt++) {
      if (attempt > 0) {
        const delay = 2 ** (attempt - 1) * 1000;
        if (this.verbose) console.error(`[debug] Retrying in ${delay}ms (attempt ${attempt}/${this.maxRetries})`);
        await new Promise(resolve => setTimeout(resolve, delay));
      }
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeout);
      try {
        const response = await fetch(url.toString(), {
          ...(typeof init === 'function' ? init() : init), redirect: 'error', signal: controller.signal,
        });
        if (!response.ok) {
          if ([502, 503, 504].includes(response.status) && attempt < retryLimit) {
            // The next attempt must not retain the previous response stream.
            await response.body?.cancel();
            continue;
          }
          if (!retryable && response.status >= 500) {
            await response.body?.cancel().catch(() => undefined);
            throw this.unknownWriteOutcome();
          }
          const errorBody = await response.text().catch(error => {
            if (controller.signal.aborted) throw error;
            return '';
          });
          throw CLIError.fromHttpStatus(response.status, errorBody, url.toString());
        }
        return await readBody(response);
      } catch (error) {
        if (!retryable && !(error instanceof CLIError)) throw this.unknownWriteOutcome();
        if (controller.signal.aborted) {
          const timeoutError = CLIError.timeout(this.timeout, url.toString());
          lastError = timeoutError;
          if (attempt < retryLimit) continue;
          throw timeoutError;
        }
        if (error instanceof CLIError) throw error;
        const mapped = error instanceof TypeError && (error.message.includes('fetch') || error.message.includes('ECONNREFUSED'))
          ? CLIError.connectionError(this.baseUrl)
          : error;
        lastError = mapped;
        if (attempt < retryLimit && error instanceof TypeError) {
          continue;
        }
        if (mapped instanceof CLIError) throw mapped;
        throw CLIError.serverError(
          `Unexpected response from Records API: ${mapped instanceof Error ? mapped.message : String(mapped)}`,
        );
      } finally {
        // Headers are only the beginning of a request; body consumption shares its deadline.
        clearTimeout(timeoutId);
      }
    }
    throw lastError instanceof CLIError ? lastError : CLIError.connectionError(this.baseUrl);
  }

  private unknownWriteOutcome(): CLIError {
    return CLIError.serverError(
      'Records did not confirm the result of the operation.',
      'Check the operation in Records before submitting it again.',
    );
  }

  async get<T>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return this.request<T>('GET', path, undefined, params);
  }

  async post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.request<T>('POST', path, body, undefined, headers);
  }

  /** A fresh body factory keeps streamed, read-only retries complete. */
  async postNdjson<T>(path: string, frames: () => Iterable<string>): Promise<T> {
    const url = this.buildUrl(path);
    return this.executeRequest(url, () => ({ method: 'POST',
      headers: { ...this.buildHeaders(), 'Content-Type': 'application/x-ndjson' },
      body: Readable.toWeb(Readable.from(frames(), { objectMode: false })) as BodyInit, duplex: 'half',
    }), async response => {
      if (!response.body) throw CLIError.invalidInput('Empty case assessment response.');
      const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
      try {
        for (;;) {
          const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength;
          if (size > 64 * 1024 * 1024) throw CLIError.invalidInput('Case assessment response exceeded its bound.');
          chunks.push(next.value);
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as T;
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        if (error instanceof CLIError) throw error;
        throw CLIError.invalidInput('Invalid case assessment response.');
      } finally { reader.releaseLock(); }
    });
  }

  async delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path);
  }

  /**
   * Fetch binary content (PDF/CSV evidence report downloads) and return
   * the raw response body as a Buffer alongside the negotiated content
   * metadata. This bypasses the JSON parsing path used by `get()` because
   * these endpoints return application/pdf or text/csv, not JSON.
   *
   * Retries follow the same rules as the JSON client.
   */
  async getBinary(
    path: string,
    params?: Record<string, string | number | boolean | undefined>,
  ): Promise<{ buffer: Buffer; contentType: string; filename?: string }> {
    const url = this.buildUrl(path);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    if (this.verbose) {
      console.error(`[debug] GET ${url.origin}${url.pathname} (binary)`);
    }

    return this.executeRequest(url, {
      method: 'GET',
      headers: this.authToken ? { Authorization: `Bearer ${this.authToken}` } : {},
    }, async response => {
      const buffer = Buffer.from(await response.arrayBuffer());
      const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
      const disposition = response.headers.get('content-disposition') ?? '';
      const filename = disposition.match(/filename="?([^";]+)"?/)?.[1];
      return { buffer, contentType, filename };
    });
  }

}

function normalizeApiBaseUrl(value: string): string {
  if (value.length > 2048) throw CLIError.invalidInput('Records API URL is too long.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw CLIError.invalidInput('Records API URL must be a valid absolute URL.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    throw CLIError.invalidInput(
      'Records API URL must use HTTPS (HTTP is allowed only for loopback development).',
    );
  }
  if (url.username || url.password || url.search || url.hash) {
    throw CLIError.invalidInput('Records API URL must not contain credentials, query parameters, or fragments.');
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

function isLoopback(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '127.0.0.1'
    || normalized === '::1';
}
