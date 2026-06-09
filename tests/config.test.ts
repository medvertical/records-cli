import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveOptions } from '../src/config.js';

describe('resolveOptions', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Clean env
    delete process.env.RECORDS_API_URL;
    delete process.env.RECORDS_SERVER_ID;
    delete process.env.RECORDS_ENVIRONMENT;
    delete process.env.RECORDS_AUTH_TOKEN;
    delete process.env.RECORDS_OUTPUT;
    delete process.env.NO_COLOR;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('should return defaults when no config or flags', () => {
    const opts = resolveOptions({});
    expect(opts.apiUrl).toBe('http://localhost:3000/api');
    expect(opts.environment).toBe('prod');
    expect(opts.json).toBe(false);
    expect(opts.quiet).toBe(false);
    expect(opts.verbose).toBe(false);
    expect(opts.timeout).toBe(30000);
  });

  it('should prefer CLI flags over defaults', () => {
    const opts = resolveOptions({
      apiUrl: 'http://custom:5000/api',
      environment: 'staging',
      json: true,
      timeout: 60000,
    });
    expect(opts.apiUrl).toBe('http://custom:5000/api');
    expect(opts.environment).toBe('staging');
    expect(opts.json).toBe(true);
    expect(opts.timeout).toBe(60000);
  });

  it('should read from environment variables', () => {
    process.env.RECORDS_API_URL = 'http://env:4000/api';
    process.env.RECORDS_SERVER_ID = '5';
    process.env.RECORDS_ENVIRONMENT = 'dev';

    const opts = resolveOptions({});
    expect(opts.apiUrl).toBe('http://env:4000/api');
    expect(opts.serverId).toBe(5);
    expect(opts.environment).toBe('dev');
  });

  it('should prefer CLI flags over environment variables', () => {
    process.env.RECORDS_API_URL = 'http://env:4000/api';
    process.env.RECORDS_ENVIRONMENT = 'dev';

    const opts = resolveOptions({
      apiUrl: 'http://flag:9000/api',
      environment: 'test',
    });
    expect(opts.apiUrl).toBe('http://flag:9000/api');
    expect(opts.environment).toBe('test');
  });

  it('should detect NO_COLOR env var', () => {
    process.env.NO_COLOR = '1';
    const opts = resolveOptions({});
    expect(opts.noColor).toBe(true);
  });

  it('should handle auth token from env', () => {
    process.env.RECORDS_AUTH_TOKEN = 'secret-token';
    const opts = resolveOptions({});
    expect(opts.authToken).toBe('secret-token');
  });
});
