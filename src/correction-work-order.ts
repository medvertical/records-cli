import { type FindingIdentity } from '@records-fhir/validation-types/validation/finding-verification';
import { getAspectFallback, getFixSuggestion } from '@records-fhir/validation-types/fix-suggestions';
import { CLIError } from './errors.js';
import type { EmbeddedResourceLocationHint } from './correction-locations.js';
import { parseGitHubFindingManifest } from './github-finding-manifest.js';
import {
  correctionCanonical, correctionRecord, correctionToken, parseCorrectionBasis, parseCorrectionFindingExport,
  type CorrectionArtifact, type CorrectionBasis, type CorrectionFinding,
} from './correction-export-input.js';

type WorkOrderKind = 'generator-correction' | 'data-correction' | 'rule-diagnosis' | 'accepted-deviation';
interface SourceHint { file: string; origin: 'issue' | 'heuristic' | 'public-source'; confidence: 'candidate'; sha256: string | null }
interface IssueHistory { url: string; observedAt: string; statement: string }
interface IssueContext { url: string; kind: WorkOrderKind; sourceHints: SourceHint[]; history: IssueHistory[]; acceptanceCriteria: string[] }
export interface WorkOrderFinding {
  identity: FindingIdentity;
  occurrences: number;
  affectedResources: { lowerBound: number; upperBound: number; exact: boolean };
  codes: string[];
  paths: string[];
  embeddedResourceHints: EmbeddedResourceLocationHint[];
  embeddedResourceHintsAreMembershipProof: false;
  annotationCoverage: Array<CorrectionFinding['annotationCoverage']>;
  unparsedResourceAnnotations: number;
  profiles: string[];
  resourceTypes: string[];
  reportedSeverities: string[];
  rawSeverities: string[];
  dispositions: string[];
  assessments: string[];
  reportedValidatorVersions: string[];
  reportedRulesetVersions: string[];
  sampleResourceRefs: string[];
  samplesOmitted: number;
  locationIncomplete: boolean;
  suggestions: Array<{ code: string; catalogResolution: 'code' | 'aspect'; why: string; fix: string; example?: string; specUrl?: string }>;
}
interface WorkOrder extends IssueContext {
  sourceRunId: number;
  findings: WorkOrderFinding[];
  missingFindings: FindingIdentity[];
  occurrences: number;
  affectedResourceBounds: { lowerBound: number; upperBound: number; exact: boolean };
  documentCount: null;
}
export interface CorrectionWorkOrderPacket {
  schemaVersion: 1;
  generatedAt: string;
  sourceRunId: number;
  purpose: 'local-investigation';
  provenance: { findingsSha256: string; manifestSha256: string; evidenceSha256: string | null; contextSha256: string | null };
  coverage: { format: string; exportComplete: boolean; runComplete: boolean | null; unknownIdentities: number; selectedGroups: number; missingGroups: number };
  basis: CorrectionBasis;
  limitations: string[];
  orders: WorkOrder[];
}

function selectedStrings(values: Array<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))].sort();
}

function publicIssueReference(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048) throw CLIError.invalidInput('History requires an issue URL.');
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search
      && /^\/[^/]+\/[^/]+\/issues\/\d+$/.test(url.pathname)
      && (!url.hash || /^#issuecomment-\d+$/.test(url.hash))) return value;
  } catch { /* Invalid references remain input errors. */ }
  throw CLIError.invalidInput('History requires an HTTPS issue or issue-comment URL.');
}

function boundedStatement(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw CLIError.invalidInput('Context statements must be nonempty bounded strings.');
  return value;
}

function list(value: unknown, limit: number): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > limit) throw CLIError.invalidInput('Context list exceeds its supported bounds.');
  return value;
}

function sourceHint(value: unknown): SourceHint {
  const hint = correctionRecord(value);
  if (typeof hint.file !== 'string' || hint.file.length > 512 || !/^[A-Za-z0-9_./-]+$/.test(hint.file)
    || hint.file.split('/').includes('..') || hint.file.startsWith('/')
    || !['issue', 'heuristic', 'public-source'].includes(String(hint.origin))
    || (hint.confidence !== undefined && hint.confidence !== 'candidate')
    || (hint.sha256 !== undefined && (typeof hint.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(hint.sha256)))) {
    throw CLIError.invalidInput('Source hints must be relative candidate paths with explicit provenance.');
  }
  return { file: hint.file, origin: hint.origin as SourceHint['origin'], confidence: 'candidate', sha256: correctionToken(hint.sha256) };
}

function issueHistory(value: unknown): IssueHistory {
  const entry = correctionRecord(value);
  if (typeof entry.observedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T[0-9:.]+Z)?$/.test(entry.observedAt)
    || !Number.isFinite(Date.parse(entry.observedAt))) throw CLIError.invalidInput('History requires a dated observation.');
  return { url: publicIssueReference(entry.url), observedAt: entry.observedAt, statement: boundedStatement(entry.statement) };
}

function parseContexts(value: unknown, issueUrls: string[]): Map<string, IssueContext> {
  if (value === undefined) return new Map();
  const context = correctionRecord(value);
  if (context.schemaVersion !== 1 || !Array.isArray(context.issues)) throw CLIError.invalidInput('Expected context schemaVersion 1 with issues.');
  const contexts = new Map<string, IssueContext>();
  for (const entry of list(context.issues, 200)) {
    const issue = correctionRecord(entry), url = publicIssueReference(issue.url);
    if (!issueUrls.includes(url) || contexts.has(url)
      || !['generator-correction', 'data-correction', 'rule-diagnosis', 'accepted-deviation'].includes(String(issue.kind))) {
      throw CLIError.invalidInput('Context must refer once to a manifest issue with an explicit work-order kind.');
    }
    contexts.set(url, {
      url, kind: issue.kind as WorkOrderKind, sourceHints: list(issue.sourceHints, 30).map(sourceHint),
      history: list(issue.history, 30).map(issueHistory), acceptanceCriteria: list(issue.acceptanceCriteria, 30).map(boundedStatement),
    });
  }
  return contexts;
}

function resourceBounds(rows: CorrectionFinding[]): { lowerBound: number; upperBound: number; exact: boolean } {
  if (rows.length === 0) return { lowerBound: 0, upperBound: 0, exact: false };
  const refs = new Set(rows.map(row => row.resourceRef).filter((ref): ref is string => ref !== null));
  if (rows.every(row => row.resourceRef !== null)) return { lowerBound: refs.size, upperBound: refs.size, exact: true };
  return {
    lowerBound: rows.reduce((maximum, row) => Math.max(maximum, row.reportedAffectedResources ?? 0), refs.size),
    upperBound: rows.reduce((sum, row) => sum + (row.reportedAffectedResources ?? row.occurrences), 0), exact: false,
  };
}

export function workOrderFinding(identity: FindingIdentity, rows: CorrectionFinding[]): WorkOrderFinding {
  const codes = selectedStrings(rows.map(row => row.code));
  const refs = selectedStrings(rows.map(row => row.resourceRef));
  const hints = new Map(rows.flatMap(row => row.embeddedResourceHints).map(hint => [
    `${hint.elementPath}:${hint.resourceIdentitySha256}`, hint]));
  const suggestions = codes.flatMap(code => {
    const specific = getFixSuggestion(code);
    const aspects = selectedStrings(rows.filter(row => row.code === code).map(row => row.aspect));
    const suggestion = specific ?? (aspects.length === 1 ? getAspectFallback(aspects[0]) : undefined);
    return suggestion ? [{ code, catalogResolution: specific ? 'code' as const : 'aspect' as const, why: suggestion.why, fix: suggestion.fix,
      ...(suggestion.example ? { example: suggestion.example } : {}),
      ...(correctionCanonical(suggestion.specUrl) ? { specUrl: suggestion.specUrl } : {}) }] : [];
  });
  return {
    identity, occurrences: rows.reduce((sum, row) => sum + row.occurrences, 0), affectedResources: resourceBounds(rows), codes,
    embeddedResourceHints: [...hints.values()], embeddedResourceHintsAreMembershipProof: false,
    annotationCoverage: [...new Set(rows.map(row => row.annotationCoverage))].sort(),
    unparsedResourceAnnotations: rows.reduce((sum, row) => sum + row.unparsedResourceAnnotations, 0),
    paths: selectedStrings(rows.map(row => row.path)), profiles: selectedStrings(rows.flatMap(row => row.profiles)),
    resourceTypes: selectedStrings(rows.map(row => row.resourceType)), reportedSeverities: selectedStrings(rows.map(row => row.reportedSeverity)),
    rawSeverities: selectedStrings(rows.map(row => row.rawSeverity)), dispositions: selectedStrings(rows.map(row => row.disposition)),
    assessments: selectedStrings(rows.map(row => row.assessment)), reportedValidatorVersions: selectedStrings(rows.map(row => row.validatorVersion)),
    reportedRulesetVersions: selectedStrings(rows.map(row => row.rulesetVersion)), sampleResourceRefs: refs.slice(0, 5),
    samplesOmitted: Math.max(0, refs.length - 5), locationIncomplete: rows.some(row => !row.path || !row.resourceRef), suggestions,
  };
}

export function buildCorrectionWorkOrders(inputs: {
  findings: CorrectionArtifact; manifest: CorrectionArtifact; evidence?: CorrectionArtifact; context?: CorrectionArtifact; generatedAt?: string;
}): CorrectionWorkOrderPacket {
  const parsedManifest = parseGitHubFindingManifest(inputs.manifest.value);
  const source = parseCorrectionFindingExport(inputs.findings.value);
  if (parsedManifest.issues.some(issue => issue.sourceRunId !== source.runId)) throw CLIError.invalidInput('Manifest and finding export refer to different runs.');
  const basis = parseCorrectionBasis(inputs.evidence?.value, source.runId);
  const contexts = parseContexts(inputs.context?.value, parsedManifest.issues.map(issue => issue.url));
  const rowsBySignature = new Map<string, CorrectionFinding[]>();
  for (const row of source.findings) {
    const rows = rowsBySignature.get(row.identity.signature);
    if (rows) rows.push(row);
    else rowsBySignature.set(row.identity.signature, [row]);
  }
  const orders = parsedManifest.issues.map(issue => {
    const context = contexts.get(issue.url) ?? { url: issue.url, kind: 'rule-diagnosis' as const, sourceHints: [], history: [], acceptanceCriteria: [] };
    const selectedRows = issue.findings.flatMap(identity => rowsBySignature.get(identity.signature) ?? []);
    const findings = issue.findings.flatMap(identity => {
      const rows = rowsBySignature.get(identity.signature);
      return rows ? [workOrderFinding(identity, rows)] : [];
    });
    return { ...context, sourceRunId: source.runId, findings,
      missingFindings: issue.findings.filter(identity => !rowsBySignature.has(identity.signature)),
      occurrences: selectedRows.reduce((sum, row) => sum + row.occurrences, 0),
      affectedResourceBounds: resourceBounds(selectedRows), documentCount: null };
  });
  return {
    schemaVersion: 1, generatedAt: inputs.generatedAt ?? new Date().toISOString(), sourceRunId: source.runId, purpose: 'local-investigation',
    provenance: { findingsSha256: inputs.findings.sha256, manifestSha256: inputs.manifest.sha256,
      evidenceSha256: inputs.evidence?.sha256 ?? null, contextSha256: inputs.context?.sha256 ?? null },
    coverage: { format: source.format, exportComplete: source.complete, runComplete: source.runComplete,
      unknownIdentities: source.unknownIdentities, selectedGroups: new Set(orders.flatMap(order => order.findings.map(finding => finding.identity.signature))).size,
      missingGroups: new Set(orders.flatMap(order => order.missingFindings.map(finding => finding.signature))).size },
    basis, orders,
    limitations: [
      'Operator-selected issue/finding assignments are retained; similar messages are not merged into a proven cause.',
      'Grouped exports do not establish resource overlap, document identity, scenario equivalence, or full run completion.',
      'Paths remain FHIRPath-like locations, not executable JSON Pointers. Strict embedded-resource annotations become hashed candidate hints; they do not establish owning documents, complete affected resources, source membership or scenarios.',
      'Source hints are candidates. A filename or digest alone does not confirm a PHP/Twig/FSH field mapping.',
      'Catalogue suggestions are investigation guidance, not executable source or JSON patches.',
      'Free diagnostics, details, payloads, secrets and unredacted resource IDs are excluded. Context statements are operator-supplied data.',
      'This packet does not establish resolution. Verify every selected finding with a comparable complete follow-up run and confirmed scenarios.',
    ],
  };
}

export function renderCorrectionWorkOrdersMarkdown(packet: CorrectionWorkOrderPacket): string {
  const json = JSON.stringify(packet, null, 2);
  const runs = json.match(/`+/g) ?? [];
  const fence = '`'.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return [
    '---', 'type: generated-reference', 'status: draft', 'owner: operator',
    'audience:', '  - operator', '  - developer', `last_reviewed: ${packet.generatedAt.slice(0, 10)}`,
    'source: generated', 'generator: records export-corrections',
    `source_artifact: ${JSON.stringify(`sha256:${packet.provenance.findingsSha256}`)}`, '---', '',
    `# Correction work orders — run ${packet.sourceRunId}`,
    '', `Generated: ${packet.generatedAt}. Purpose: local investigation.`, '',
    ...packet.orders.flatMap(order => [
      `## ${order.url.replace(/\s/g, ' ').replace(/[`<>[\]_*]/g, character => `\\${character}`)}`, '', `Kind: ${order.kind}. Selected groups: ${order.findings.length}; observed occurrences: ${order.occurrences}.`,
      `Affected resources: ${order.affectedResourceBounds.lowerBound}–${order.affectedResourceBounds.upperBound}${order.affectedResourceBounds.exact ? ' (exact)' : ' (bounds; overlap unproven)'}. Document count: unknown.`,
      `Missing selected identities: ${order.missingFindings.length}. Source hints remain candidates.`, '',
    ]),
    `Export complete: ${packet.coverage.exportComplete}; run complete: ${packet.coverage.runComplete ?? 'unknown'}.`,
    `Missing basis fields: ${packet.basis.missing.join(', ') || 'none in the supplied metadata; confirm against source artefacts'}.`, '',
    'The following JSON is the complete work-order data, including dated context, source candidates and limitations.', '',
    `${fence}json`, json, fence, '',
  ].join('\n');
}
