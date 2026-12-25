import { readFileSync, statSync } from 'node:fs';
import {
  verifyFindingsResultSchema,
  type FindingIdentity, type FindingVerificationStatus, type VerifyFindingsResult,
} from '@records-fhir/validation-types/validation/finding-verification';
import type { RecordsClient } from './client.js';
import { CLIError } from './errors.js';
import { parseGitHubFindingManifest, type GitHubFindingManifest } from './github-finding-manifest.js';
import { ExitCode, type ExitCodeValue } from './types.js';

export function readGitHubFindingManifest(path: string): GitHubFindingManifest {
  let value: unknown;
  try {
    if (statSync(path).size > 1_048_576) throw new Error('Manifest exceeds 1 MiB');
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw CLIError.invalidInput('Cannot read the finding manifest. Expected a JSON file no larger than 1 MiB.');
  }
  return parseGitHubFindingManifest(value);
}

export interface GitHubFindingVerificationResult {
  success: boolean;
  exitCode: ExitCodeValue;
  verificationRunId: number;
  issues: Array<{ url: string; status: FindingVerificationStatus; verification: VerifyFindingsResult;
    batches: VerifyFindingsResult[] }>;
}

export async function verifyGitHubFindings(
  client: Pick<RecordsClient, 'post'>,
  manifest: GitHubFindingManifest,
  verificationRunId: number,
): Promise<GitHubFindingVerificationResult> {
  if (!Number.isSafeInteger(verificationRunId) || verificationRunId <= 0) {
    throw CLIError.invalidInput('Invalid finding manifest or verification run ID.');
  }
  const parsed = parseGitHubFindingManifest(manifest);
  const issues: GitHubFindingVerificationResult['issues'] = [];
  const cache = new Map<string, VerifyFindingsResult>();
  for (const issue of parsed.issues) {
    const batches: VerifyFindingsResult[] = [];
    for (let offset = 0; offset < issue.findings.length; offset += 50) {
      const findings = issue.findings.slice(offset, offset + 50);
      const key = JSON.stringify([issue.sourceRunId, findings]);
      let batch = cache.get(key);
      if (!batch) {
        batch = await verifyFindingBatch(client, issue.sourceRunId, verificationRunId, findings);
        cache.set(key, batch);
      }
      batches.push(batch);
    }
    if (batches.some(batch => batch.validatorChanged !== batches[0].validatorChanged)) {
      throw CLIError.serverError('Records returned inconsistent validator comparison evidence across finding batches.');
    }
    const verification: VerifyFindingsResult = {
      sourceRunId: issue.sourceRunId, verificationRunId, validatorChanged: batches[0].validatorChanged,
      findings: batches.flatMap(batch => batch.findings),
    };
    const statuses = verification.findings.map(finding => finding.status);
    const status = statuses.includes('persists') ? 'persists' : statuses.includes('not_comparable') ? 'not_comparable'
      : statuses.includes('inconclusive') ? 'inconclusive' : 'resolved';
    issues.push({ url: issue.url, status, verification, batches });
  }
  const success = issues.every(issue => issue.status === 'resolved');
  const uncertain = issues.some(issue => issue.verification.findings.some(finding =>
    finding.status === 'not_comparable' || finding.status === 'inconclusive'));
  return { success, exitCode: uncertain ? ExitCode.ERROR : success ? ExitCode.PASS : ExitCode.FAIL, verificationRunId, issues };
}

async function verifyFindingBatch(
  client: Pick<RecordsClient, 'post'>,
  sourceRunId: number,
  verificationRunId: number,
  findings: FindingIdentity[],
): Promise<VerifyFindingsResult> {
  const response = await client.post<{ verification?: unknown }>('/api/validation/runs/verify-findings', {
    sourceRunId, verificationRunId, findings,
  });
  const result = verifyFindingsResultSchema.safeParse(response.verification);
  if (!result.success || result.data.sourceRunId !== sourceRunId || result.data.verificationRunId !== verificationRunId
    || result.data.findings.length !== findings.length
    || new Set(result.data.findings.map(finding => finding.identity.signature)).size !== findings.length
    || result.data.findings.some(finding => !findings.some(expected =>
      expected.kind === finding.identity.kind && expected.signature === finding.identity.signature))) {
    throw CLIError.serverError('Records returned incomplete or mismatched finding verification evidence.');
  }
  return result.data;
}
