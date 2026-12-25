import http from "node:http";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import { startStandaloneInfernoWrapperServer, parseSafePin } from "../../src/commands/serve-inferno-wrapper.js";
import type { AddressInfo } from "node:net";

describe("serve-inferno-wrapper", () => {
describe('serve-inferno-wrapper standalone CLI server', () => {
  const servers: http.Server[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()!;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('serves /validator/version, /igs, /profiles, PUT /igs/:id/:version, rejects unsafe /igs pins, and returns OperationOutcome from /validate', async () => {
    const cacheDir = mkdtempSync(path.join(os.tmpdir(), 'records-cli-inferno-'));
    tempDirs.push(cacheDir);
    mkdirSync(path.join(cacheDir, 'hl7.fhir.us.core#6.1.0', 'package'), { recursive: true });
    writeFileSync(
      path.join(cacheDir, 'hl7.fhir.us.core#6.1.0', 'package', '.index.json'),
      JSON.stringify({
        files: [{ resourceType: 'StructureDefinition', url: 'http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient' }],
      }),
    );

    const server = await startStandaloneInfernoWrapperServer({
      port: 0,
      host: '127.0.0.1',
      fhirVersion: 'R4',
      initialIgs: [],
      packageCacheDir: cacheDir,
    });
    servers.push(server);
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected bound TCP port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const verRes = await fetch(`${baseUrl}/validator/version`);
    expect(verRes.status).toBe(200);
    expect(await verRes.text()).toContain('records-fhir-validator/');

    const igsRes = await fetch(`${baseUrl}/igs`);
    expect(igsRes.status).toBe(200);
    expect(await igsRes.json()).toEqual(['hl7.fhir.us.core#6.1.0']);

    const putRes = await fetch(`${baseUrl}/igs/hl7.fhir.us.core/6.1.0`, { method: 'PUT' });
    expect(putRes.status).toBe(200);
    expect((await putRes.json() as { pin: string }).pin).toBe('hl7.fhir.us.core#6.1.0');

    const profilesRes = await fetch(`${baseUrl}/profiles`);
    expect(profilesRes.status).toBe(200);
    expect(await profilesRes.json()).toEqual(['http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient']);

    const ssrfRes = await fetch(`${baseUrl}/igs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain' },
      body: 'https://evil.example.org/ig.tgz#1.0.0',
    });
    expect(ssrfRes.status).toBe(400);

    const jsonVal = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: JSON.stringify({ resourceType: 'Patient', id: 'inferno-live-pt-1' }),
    });
    expect(jsonVal.status).toBe(200);
    const jsonBody = await jsonVal.json() as { resourceType: string; issue: Array<{ severity: string }> };
    expect(jsonBody.resourceType).toBe('OperationOutcome');
    expect(Array.isArray(jsonBody.issue)).toBe(true);

    const xmlVal = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+xml' },
      body: '<Patient xmlns="http://hl7.org/fhir"><id value="inferno-xml-1"/></Patient>',
    });
    expect(xmlVal.status).toBe(200);
    const xmlBody = await xmlVal.json() as { resourceType: string; issue: unknown[] };
    expect(xmlBody.resourceType).toBe('OperationOutcome');

    const badVal = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badVal.status).toBe(400);
    const badBody = await badVal.json() as { resourceType: string };
    expect(badBody.resourceType).toBe('OperationOutcome');

    const exampleUrlPatient = JSON.stringify({
      resourceType: 'Patient',
      id: 'inferno-example-url-pt',
      identifier: [{ system: 'http://example.org/mrn', value: '123' }],
    });
    const allowedRes = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: exampleUrlPatient,
    });
    expect(allowedRes.status).toBe(200);
    const allowedBody = await allowedRes.json() as { issue: Array<{ severity: string; diagnostics?: string; details?: { text?: string } }> };
    expect(allowedBody.issue.some(i => i.severity === 'error' && (i.diagnostics ?? i.details?.text ?? '').includes('Example URLs'))).toBe(false);

    const strictServer = await startStandaloneInfernoWrapperServer({
      port: 0,
      host: '127.0.0.1',
      fhirVersion: 'R4',
      initialIgs: [],
      packageCacheDir: cacheDir,
      allowExampleUrls: false,
    });
    servers.push(strictServer);
    const strictAddr = strictServer.address();
    if (!strictAddr || typeof strictAddr === 'string') throw new Error('Expected bound TCP port');
    const strictRes = await fetch(`http://127.0.0.1:${strictAddr.port}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/fhir+json' },
      body: exampleUrlPatient,
    });
    expect(strictRes.status).toBe(200);
    const strictBody = await strictRes.json() as { issue: Array<{ severity: string; diagnostics?: string; details?: { text?: string } }> };
    expect(strictBody.issue.some(i => i.severity === 'error' && (i.diagnostics ?? i.details?.text ?? '').includes('Example URLs'))).toBe(true);

    // Modern inferno-core FHIR_RESOURCE_VALIDATOR_URL v2 protocol (validationContext + filesToValidate + sessionId)
    const v2Res = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        validationContext: {
          sv: '4.0.1',
          igs: ['hl7.fhir.us.core#6.1.0'],
          profiles: ['http://hl7.org/fhir/StructureDefinition/Patient'],
          allowExampleUrls: false,
        },
        filesToValidate: [
          { fileName: 'secret-patient.json', fileContent: exampleUrlPatient, fileType: 'json' },
        ],
        sessionId: 'inferno-v2-session-1',
      }),
    });
    expect(v2Res.status).toBe(200);
    const v2Body = await v2Res.json() as {
      sessionId: string;
      outcomes: Array<{
        fileInfo: { fileName: string; fileContent: string; fileType: string };
        issues: Array<{ level: string; type: string; location: string; message: string; messageId?: string }>;
      }>;
    };
    expect(v2Body.sessionId).toBe('inferno-v2-session-1');
    expect(v2Body.outcomes).toHaveLength(1);
    expect(v2Body.outcomes[0]?.fileInfo).toEqual({ fileName: 'secret-patient.json', fileContent: '', fileType: 'json' });
    expect(JSON.stringify(v2Body)).not.toContain('inferno-example-url-pt');
    expect(v2Body.outcomes[0]?.issues.some(i => i.level === 'ERROR' && i.message.includes('Example URLs'))).toBe(true);

    // Legacy cliContext v2 protocol + unsafe IG pin rejection
    const unsafeV2Res = await fetch(`${baseUrl}/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cliContext: { sv: '4.0.1', igs: ['https://evil.example.org/ig.tgz#1.0.0'], profiles: [] },
        filesToValidate: [{ fileName: 'pt.json', fileContent: '{"resourceType":"Patient"}', fileType: 'json' }],
      }),
    });
    expect(unsafeV2Res.status).toBe(400);
  }, 30_000);
});
});
describe("serve-inferno-wrapper-hardening", () => {
const PHI = 'SSN-123-45-6789-Jane-Doe';

interface RawResponse { status: number; body: string }

function rawRequest(port: number, opts: { method: string; path: string; headers?: http.OutgoingHttpHeaders; chunks?: string[] }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let responded = false;
    let writeStopped = false;
    let lastError: Error | undefined;
    let releaseWriter: () => void = () => {};
    const responseSeen = new Promise<void>(r => { releaseWriter = r; });
    const req = http.request({ host: '127.0.0.1', port, method: opts.method, path: opts.path, headers: opts.headers }, res => {
      responded = true;
      writeStopped = true;
      releaseWriter();
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      writeStopped = true;
      releaseWriter();
      if (responded) return;
      // Early 413 + Connection: close closes the server socket while chunks are in flight;
      // the HTTP response still arrives on the readable side before 'close'.
      if (error.code === 'EPIPE' || error.code === 'ECONNRESET') {
        lastError = error;
        return;
      }
      reject(error);
    });
    req.on('close', () => {
      if (!responded) reject(lastError ?? new Error('Socket closed before HTTP response'));
    });
    void (async () => {
      for (const chunk of opts.chunks ?? []) {
        if (writeStopped) break;
        await Promise.race([new Promise<void>(r => req.write(chunk, () => r())), responseSeen]);
      }
      if (!writeStopped) req.end();
    })();
  });
}

describe('serve-inferno-wrapper hardening', () => {
  let server: http.Server;
  let port: number;
  let cacheDir: string;

  beforeAll(async () => {
    cacheDir = mkdtempSync(path.join(os.tmpdir(), 'records-cli-inferno-hardening-'));
    mkdirSync(path.join(cacheDir, 'hl7.fhir.us.core#6.1.0', 'package'), { recursive: true });
    server = await startStandaloneInfernoWrapperServer({ port: 0, host: '127.0.0.1', fhirVersion: 'R4', initialIgs: [], packageCacheDir: cacheDir });
    port = (server.address() as AddressInfo).port;
  }, 30_000);

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('enforces strict package pin allowlists', async () => {
    expect(parseSafePin('hl7.fhir.uv.ips#1.1.0-ballot').pin).toBe('hl7.fhir.uv.ips#1.1.0-ballot');
    for (const bad of ['https://evil/x.tgz#1.0.0', 'a..b#1.0.0', 'a#1..0', 'a/b#1', 'a\\b#1', '%2e#1', 'a b#1', 'a#1\u0000', 'a@b#1', 'a:b#1', `${'a'.repeat(129)}#1`, 'a#b#c']) {
      expect(() => parseSafePin(bad), bad).toThrow();
    }
    await expect(startStandaloneInfernoWrapperServer({ port: 0, host: '127.0.0.1', fhirVersion: 'R4', initialIgs: ['../etc#1.0.0'] })).rejects.toThrow();
  });

  it('rejects unsafe /igs requests without fetching and survives hostile Host headers', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const body of ['file:///etc/passwd#1.0.0', 'hl7.fhir.us.core#%2e%2e', '{"id":"http://169.254.169.254","version":"1"}']) {
      const res = await rawRequest(port, { method: 'PUT', path: '/igs', headers: { 'Content-Type': 'text/plain' }, chunks: [body] });
      expect(res.status, body).toBe(400);
      expect(JSON.parse(res.body).resourceType).toBe('OperationOutcome');
    }
    expect((await rawRequest(port, { method: 'PUT', path: '/igs/..%2F..%2Fetc/1.0.0' })).status).toBe(400);
    const badEncoding = await rawRequest(port, { method: 'PUT', path: '/igs/hl7.fhir.us.core/%E0%A4%A' });
    expect(badEncoding.status).toBe(400);
    expect(badEncoding.body).not.toMatch(/URIError|\n\s+at\s/);
    const bigIg = await rawRequest(port, { method: 'POST', path: '/igs', headers: { 'Content-Type': 'text/plain' }, chunks: ['a'.repeat(11 * 1024)] });
    expect(bigIg.status).toBe(413);
    const hostile = await rawRequest(port, { method: 'GET', path: '/validator/version', headers: { Host: 'bad host:%%' } });
    expect([200, 400]).toContain(hostile.status);
    expect((await rawRequest(port, { method: 'GET', path: '/validator/version' })).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('returns sanitized 400 OperationOutcomes for malformed payloads', async () => {
    const cases: Array<[string, string]> = [
      ['application/fhir+json', PHI],
      ['application/fhir+xml', `<Patient xmlns="http://hl7.org/fhir"><name value="${PHI}"></Patient>`],
      ['application/fhir+xml', `<Patient xmlns="urn:${PHI}"/>`],
      ['application/json', JSON.stringify({ cliContext: { igs: [] }, filesToValidate: [{ fileName: 'p.json', fileContent: `{${PHI}` }] })],
    ];
    for (const [contentType, body] of cases) {
      const res = await rawRequest(port, { method: 'POST', path: '/validate', headers: { 'Content-Type': contentType }, chunks: [body] });
      expect(res.status, body).toBe(400);
      expect(JSON.parse(res.body).resourceType).toBe('OperationOutcome');
      expect(res.body).not.toContain('123-45');
    }
  });

  it('rejects declared and streamed oversize bodies with 413 before buffering', async () => {
    const declared = await rawRequest(port, { method: 'POST', path: '/validate', headers: { 'Content-Type': 'application/json', 'Content-Length': String(50 * 1024 * 1024) } });
    expect(declared.status).toBe(413);
    expect(JSON.parse(declared.body).issue[0].code).toBe('too-costly');
    const mb = 'x'.repeat(1024 * 1024);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const streamed = await rawRequest(port, {
        method: 'POST', path: '/validate', headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
        chunks: Array.from({ length: 12 }, () => mb),
      });
      expect(streamed.status, `attempt ${attempt + 1}`).toBe(413);
      expect(JSON.parse(streamed.body).issue[0].code).toBe('too-costly');
    }
    expect((await rawRequest(port, { method: 'GET', path: '/igs' })).status).toBe(200);
  });

  it('caps envelope amplification and sanitizes echoed file names', async () => {
    const file = { fileName: 'pt\u0000\u001b.json', fileContent: `{"resourceType":"Patient","id":"${PHI}"}`, fileType: 'json' };
    const ok = await rawRequest(port, { method: 'POST', path: '/validate', headers: { 'Content-Type': 'application/json' }, chunks: [JSON.stringify({ validationContext: { igs: [] }, filesToValidate: [file] })] });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body).outcomes[0].fileInfo).toEqual({ fileName: 'pt.json', fileContent: '', fileType: 'json' });
    expect(ok.body).not.toContain(PHI);
    const many = JSON.stringify({ validationContext: { igs: [] }, filesToValidate: Array.from({ length: 51 }, () => file) });
    expect((await rawRequest(port, { method: 'POST', path: '/validate', headers: { 'Content-Type': 'application/json' }, chunks: [many] })).status).toBe(400);
    const profiles = Array.from({ length: 21 }, (_v, i) => `http://example.org/StructureDefinition/p${i}`).join(',');
    const viaQuery = await rawRequest(port, { method: 'POST', path: `/validate?profile=${profiles}`, headers: { 'Content-Type': 'application/fhir+json' }, chunks: ['{"resourceType":"Patient"}'] });
    expect(viaQuery.status).toBe(400);
  });
});
});
