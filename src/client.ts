import type { GlobalOptions } from './types.js';
import { CLIError } from './errors.js';

export class RecordsClient {
  private baseUrl: string;
  private timeout: number;
  private authToken?: string;
  private verbose: boolean;
  private maxRetries: number;

  constructor(options: GlobalOptions) {
    this.baseUrl = options.apiUrl.replace(/\/+$/, '');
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

  private async request<T>(method: string, path: string, body?: unknown, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    if (this.verbose) {
      console.error(`[debug] ${method} ${url.toString()}`);
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    let lastError: unknown;
    const maxRetries = this.maxRetries;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetch(url.toString(), {
          method,
          headers: this.buildHeaders(),
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
          // Retry on 502/503/504
          if ([502, 503, 504].includes(response.status) && attempt < maxRetries) {
            const delay = Math.pow(2, attempt) * 1000;
            if (this.verbose) {
              console.error(`[debug] HTTP ${response.status}, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
            }
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }

          const errorBody = await response.text().catch(() => '');
          throw CLIError.fromHttpStatus(response.status, errorBody, url.toString());
        }

        return await response.json() as T;
      } catch (error) {
        clearTimeout(timeoutId);
        lastError = error;

        if (error instanceof CLIError) throw error;

        if (error instanceof DOMException && error.name === 'AbortError') {
          throw CLIError.timeout(this.timeout, url.toString());
        }

        if (error instanceof TypeError && (error.message.includes('fetch') || error.message.includes('ECONNREFUSED'))) {
          throw CLIError.connectionError(this.baseUrl);
        }

        // Retry network errors
        if (attempt < maxRetries) {
          const delay = Math.pow(2, attempt) * 1000;
          if (this.verbose) {
            console.error(`[debug] Network error, retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
          }
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      }
    }

    throw lastError instanceof CLIError ? lastError : CLIError.connectionError(this.baseUrl);
  }

  async get<T>(path: string, params?: Record<string, string | number | boolean | undefined>): Promise<T> {
    return this.request<T>('GET', path, undefined, params);
  }

  async post<T>(path: string, body?: unknown): Promise<T> {
    return this.request<T>('POST', path, body);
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
    const url = new URL(`${this.baseUrl}${path}`);
    if (params) {
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    if (this.verbose) {
      console.error(`[debug] GET ${url.toString()} (binary)`);
    }

    let lastError: unknown;
    const maxRetries = this.maxRetries;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeout);

      try {
        const response = await fetch(url.toString(), {
          method: 'GET',
          headers: { Authorization: this.authToken ? `Bearer ${this.authToken}` : '' },
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        if (!response.ok) {
          if ([502, 503, 504].includes(response.status) && attempt < maxRetries) {
            const delay = Math.pow(2, attempt) * 1000;
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }
          const errorBody = await response.text().catch(() => '');
          throw CLIError.fromHttpStatus(response.status, errorBody, url.toString());
        }

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
        const disposition = response.headers.get('content-disposition') ?? '';
        const match = disposition.match(/filename="?([^";]+)"?/);
        const filename = match?.[1];
        return { buffer, contentType, filename };
      } catch (error) {
        clearTimeout(timeoutId);
        lastError = error;
        if (error instanceof CLIError) throw error;
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw CLIError.timeout(this.timeout, url.toString());
        }
        if (error instanceof TypeError && (error.message.includes('fetch') || error.message.includes('ECONNREFUSED'))) {
          throw CLIError.connectionError(this.baseUrl);
        }
        if (attempt < maxRetries) {
          const delay = Math.pow(2, attempt) * 1000;
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      }
    }

    throw lastError instanceof CLIError ? lastError : CLIError.connectionError(this.baseUrl);
  }
}
