import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { calculateValidationIssueScore } from '@records-fhir/validation-types';
import { validateFiles } from '../../src/commands/validate-file-runner.js';
import type { ValidationIssue } from '../../src/local-validator.js';

const mocks = vi.hoisted(() => ({ local: vi.fn(), engine: vi.fn(), post: vi.fn() }));
vi.mock('../../src/local-validator.js', () => ({ validateLocally: mocks.local }));
vi.mock('../../src/engine-validator.js', () => ({ validateWithEngine: mocks.engine }));
vi.mock('../../src/client.js', () => ({ RecordsClient: class { post = mocks.post; } }));

let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'records-score-'));
  path = join(directory, 'patient.json');
  writeFileSync(path, JSON.stringify({ resourceType: 'Patient' }));
});
afterEach(() => { rmSync(directory, { recursive: true, force: true }); vi.clearAllMocks(); });

describe('CLI resource issue-count score', () => {
  it.each(['local', 'engine', 'remote'] as const)('uses canonical severity weights in %s mode', async mode => {
    const severities: ValidationIssue['severity'][] = [
      'error', 'warning', 'warning', 'information', 'information', 'information',
    ];
    const issues = severities.map(severity => ({ severity, code: 'fixture', message: 'Fixture issue' }));
    mocks.local.mockReturnValue(issues);
    mocks.engine.mockResolvedValue(issues);
    mocks.post.mockResolvedValue({ data: { issues } });
    const [result] = await validateFiles([path], {
      format: 'json', engine: mode === 'engine', remote: mode === 'remote',
    }, { apiUrl: 'http://localhost', timeout: 1_000, retryAttempts: 0,
      json: true, quiet: false, verbose: false, noColor: true });

    expect(result.issues).toEqual(issues);
    expect(result.score).toBe(72);
    expect(result.score).toBe(calculateValidationIssueScore(1, 2, 3));
  });
});
