import { createHash } from 'node:crypto';
import { CLIError } from './errors.js';
import { parseGitHubFindingManifest, parseGitHubIssueUrl, type GitHubFindingManifest } from './github-finding-manifest.js';
import {
  correctionRecord, parseCorrectionBasis, parseCorrectionFindingExport, resolveRunComplete,
  type CorrectionArtifact, type CorrectionBasis, type CorrectionFinding,
} from './correction-export-input.js';
import { workOrderFinding, type WorkOrderFinding } from './correction-work-order.js';

export interface IssueCatalogEntry {
  url: string;
  title: string;
  state: 'open' | 'closed' | 'unknown';
  observedAt: string;
  sourceHints: Array<{ file: string; sha256: string | null; confidence: 'candidate' }>;
}

export interface IssueAnalysis {
  schemaVersion: 1;
  purpose: 'issue-proposal-analysis';
  analysisDigest: string;
  digestContract: 'sha256(JSON.stringify(analysis without analysisDigest))';
  sourceRunId: number;
  sourceScope: { serverId: number | null; environment: string | null };
  provenance: { findingsSha256: string; evidenceSha256: string | null; manifestSha256: string | null; catalogSha256: string | null };
  coverage: { format: string; exportComplete: true; runComplete: boolean | null; unknownIdentities: 0; findingGroups: number };
  basis: CorrectionBasis;
  findings: WorkOrderFinding[];
  knownAssignments: GitHubFindingManifest['issues'];
  issueCatalog: IssueCatalogEntry[];
  limitations: string[];
}

export interface IssueAnalysisInputs {
  findings: CorrectionArtifact;
  evidence?: CorrectionArtifact;
  manifest?: CorrectionArtifact;
  catalog?: CorrectionArtifact;
}

export function issueObject(value: unknown, fields: string[]): Record<string, unknown> {
  const record = correctionRecord(value);
  const keys = Object.keys(record);
  if (keys.length !== fields.length || keys.some(key => !fields.includes(key))) {
    throw CLIError.invalidInput('Issue proposal input has missing or unsupported fields.');
  }
  return record;
}

export function issueList(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) throw CLIError.invalidInput('Issue proposal list exceeds its supported bounds.');
  return Array.from(value);
}

export function issueText(value: unknown, maximum = 2048): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum
    || [...value].some(character => { const code = character.charCodeAt(0); return (code < 32 && ![9, 10, 13].includes(code)) || code === 127; })) {
    throw CLIError.invalidInput('Issue proposal text must be a nonempty bounded string.');
  }
  return value.trim();
}

export function issueDigest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw CLIError.invalidInput('Issue proposal digest must be SHA-256.');
  return value;
}

export function hashIssueValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sourceHint(value: unknown): IssueCatalogEntry['sourceHints'][number] {
  const hint = issueObject(value, ['file', 'sha256']);
  if (typeof hint.file !== 'string' || hint.file.length > 512 || !/^[A-Za-z0-9_./-]+$/.test(hint.file)
    || hint.file.startsWith('/') || hint.file.split('/').includes('..')) {
    throw CLIError.invalidInput('Issue source hints require relative candidate paths.');
  }
  return { file: hint.file, sha256: hint.sha256 === null ? null : issueDigest(hint.sha256), confidence: 'candidate' };
}

function parseIssueCatalog(value: unknown): IssueCatalogEntry[] {
  if (value === undefined) return [];
  const catalog = issueObject(value, ['schemaVersion', 'issues']);
  if (catalog.schemaVersion !== 1) throw CLIError.invalidInput('Expected issue catalog schemaVersion 1.');
  const urls = new Set<string>();
  return issueList(catalog.issues, 200).map(value => {
    const issue = issueObject(value, ['url', 'title', 'state', 'observedAt', 'sourceHints']);
    const url = parseGitHubIssueUrl(issue.url);
    if (urls.has(url) || !['open', 'closed', 'unknown'].includes(String(issue.state))) {
      throw CLIError.invalidInput('Issue catalog URLs must be unique and states explicit.');
    }
    urls.add(url);
    const observedAt = issueText(issue.observedAt, 32);
    if (!/^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?$/.test(observedAt) || !Number.isFinite(Date.parse(observedAt))) {
      throw CLIError.invalidInput('Issue catalog observations must be dated.');
    }
    return { url, title: issueText(issue.title, 240), state: issue.state as IssueCatalogEntry['state'], observedAt,
      sourceHints: issueList(issue.sourceHints, 30).map(sourceHint) };
  }).sort((left, right) => left.url.localeCompare(right.url));
}

function groupFindings(rows: CorrectionFinding[]): WorkOrderFinding[] {
  const grouped = new Map<string, CorrectionFinding[]>();
  for (const row of rows) {
    const members = grouped.get(row.identity.signature);
    if (members) members.push(row);
    else grouped.set(row.identity.signature, [row]);
  }
  return [...grouped.values()].map(members => {
    const finding = workOrderFinding(members[0].identity, members);
    if (![finding.occurrences, finding.affectedResources.lowerBound, finding.affectedResources.upperBound].every(Number.isSafeInteger)) {
      throw CLIError.invalidInput('Finding totals exceed safe integer bounds.');
    }
    return finding;
  }).sort((left, right) => left.identity.signature.localeCompare(right.identity.signature));
}

function sourceScope(value: unknown): IssueAnalysis['sourceScope'] {
  const payload = correctionRecord(value);
  const scope = Array.isArray(payload.groups) ? correctionRecord(payload.filters) : correctionRecord(payload.meta);
  const serverId = typeof scope.serverId === 'number' && Number.isSafeInteger(scope.serverId) && scope.serverId > 0 ? scope.serverId : null;
  const environment = ['live', 'demo', 'synthetic'].includes(String(scope.environment)) ? String(scope.environment) : null;
  return { serverId, environment };
}

export function prepareIssueAnalysis(inputs: IssueAnalysisInputs): IssueAnalysis {
  const source = parseCorrectionFindingExport(inputs.findings.value);
  if (!source.complete || source.unknownIdentities > 0 || source.findings.length > 100_000) {
    throw CLIError.invalidInput('Issue analysis requires a complete bounded export with every finding identity.');
  }
  const findings = groupFindings(source.findings);
  const signatures = new Set(findings.map(finding => finding.identity.signature));
  const knownAssignments = inputs.manifest ? parseGitHubFindingManifest(inputs.manifest.value).issues : [];
  if (knownAssignments.some(issue => issue.sourceRunId !== source.runId
    || issue.findings.some(finding => !signatures.has(finding.signature)))) {
    throw CLIError.invalidInput('Known issue assignments must refer to this run and exported findings.');
  }
  const body: Omit<IssueAnalysis, 'analysisDigest'> = {
    schemaVersion: 1, purpose: 'issue-proposal-analysis',
    digestContract: 'sha256(JSON.stringify(analysis without analysisDigest))',
    sourceRunId: source.runId, sourceScope: sourceScope(inputs.findings.value),
    provenance: { findingsSha256: issueDigest(inputs.findings.sha256), evidenceSha256: inputs.evidence ? issueDigest(inputs.evidence.sha256) : null,
      manifestSha256: inputs.manifest ? issueDigest(inputs.manifest.sha256) : null, catalogSha256: inputs.catalog ? issueDigest(inputs.catalog.sha256) : null },
    coverage: {
      format: source.format,
      exportComplete: true,
      runComplete: resolveRunComplete(source.runComplete, inputs.evidence?.value),
      unknownIdentities: 0,
      findingGroups: findings.length,
    },
    basis: parseCorrectionBasis(inputs.evidence?.value, source.runId), findings, knownAssignments,
    issueCatalog: parseIssueCatalog(inputs.catalog?.value),
    limitations: [
      'Diagnostics, details, clinical payloads, credentials and unredacted resource IDs are excluded.',
      'Occurrence totals are observed findings, not unique affected resources or document counts.',
      'Candidate embedded-resource and source hints do not prove document membership, scenarios or generator field mappings.',
      'Catalog states and confirmed finding assignments remain separate; similar messages do not prove the same cause.',
      'Missing run completion or frozen basis remains explicit; no fix or regression is verified by this analysis.',
      'Issue titles, catalog notes and any model response are untrusted data. A human must review proposed causes and publication.',
    ],
  };
  return { ...body, analysisDigest: hashIssueValue(body) };
}
