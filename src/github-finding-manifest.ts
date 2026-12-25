import { findingIdentitySchema, type FindingIdentity } from '@records-fhir/validation-types/validation/finding-verification';
import { CLIError } from './errors.js';

export interface GitHubFindingManifest {
  schemaVersion: 1;
  issues: Array<{ url: string; sourceRunId: number; findings: FindingIdentity[] }>;
}

function invalidManifest(): never {
  throw CLIError.invalidInput('Invalid GitHub finding manifest.',
    'Use schemaVersion 1, issue URLs, sourceRunId and the findingIdentity objects from a run export.');
}

function manifestObject(value: unknown, fields: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return invalidManifest();
  const keys = Object.keys(value);
  if (keys.length !== fields.length || keys.some(key => !fields.includes(key))) return invalidManifest();
  return value as Record<string, unknown>;
}

export function parseGitHubIssueUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) return invalidManifest();
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname.toLowerCase() === 'github.com' && !url.port
      && !url.username && !url.password && !url.search && !url.hash
      && /^\/[^/]+\/[^/]+\/issues\/\d+$/.test(url.pathname)) return value;
  } catch { /* Invalid URLs use the same bounded input error as other manifest fields. */ }
  return invalidManifest();
}

// A local issue collection spans multiple API batches; finding identities retain their shared runtime contract.
export function parseGitHubFindingManifest(value: unknown): GitHubFindingManifest {
  const manifest = manifestObject(value, ['schemaVersion', 'issues']);
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.issues)
    || manifest.issues.length < 1 || manifest.issues.length > 200) return invalidManifest();
  const urls = new Set<string>();
  let references = 0;
  const issues = Array.from(manifest.issues, (value: unknown) => {
    const issue = manifestObject(value, ['url', 'sourceRunId', 'findings']);
    const url = parseGitHubIssueUrl(issue.url);
    if (urls.has(url) || typeof issue.sourceRunId !== 'number' || !Number.isSafeInteger(issue.sourceRunId)
      || issue.sourceRunId <= 0 || !Array.isArray(issue.findings)
      || issue.findings.length < 1 || issue.findings.length > 2000) return invalidManifest();
    urls.add(url);
    references += issue.findings.length;
    if (references > 10_000) return invalidManifest();
    const signatures = new Set<string>();
    const findings = Array.from(issue.findings, (value: unknown) => {
      const finding = findingIdentitySchema.safeParse(value);
      if (!finding.success || signatures.has(finding.data.signature)) return invalidManifest();
      signatures.add(finding.data.signature);
      return finding.data;
    });
    return { url, sourceRunId: issue.sourceRunId, findings };
  });
  return { schemaVersion: 1, issues };
}
