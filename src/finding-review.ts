import { findingIdentitySchema } from '@records-fhir/validation-types/validation/finding-verification';
import { CLIError } from './errors.js';
import { parseCorrectionBasis, parseCorrectionFindingExport, resolveRunComplete, type CorrectionArtifact } from './correction-export-input.js';
import { hashIssueValue, issueDigest, issueList, issueObject } from './issue-analysis.js';

const STATUSES = ['confirmed-violation', 'unverified', 'policy', 'guidance', 'rule-defect', 'population-review'] as const;
type ReviewStatus = typeof STATUSES[number];
const token = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9.-]{0,127}$/.test(value)) throw CLIError.invalidInput('Review labels must be bounded metadata tokens.');
  return value;
};

export function prepareFindingReview(input: {
  findings: CorrectionArtifact; evidence: CorrectionArtifact; decisions: CorrectionArtifact; proofs: CorrectionArtifact[];
}) {
  const source = parseCorrectionFindingExport(input.findings.value);
  if (source.format !== 'issue-groups' || !source.complete || source.unknownIdentities > 0 || source.findings.length > 100_000) {
    throw CLIError.invalidInput('A review requires the complete grouped run-scoped finding export.');
  }
  const basis = parseCorrectionBasis(input.evidence.value, source.runId);
  const decisions = issueObject(input.decisions.value, ['schemaVersion', 'sourceRunId', 'findingsSha256', 'evidenceSha256', 'assessments']);
  if (decisions.schemaVersion !== 1 || decisions.sourceRunId !== source.runId
    || issueDigest(decisions.findingsSha256) !== issueDigest(input.findings.sha256)
    || issueDigest(decisions.evidenceSha256) !== issueDigest(input.evidence.sha256)) {
    throw CLIError.invalidInput('Review decisions refer to a different export, run or basis.');
  }
  const runComplete = resolveRunComplete(source.runComplete, input.evidence.value);
  const proofs = new Set(input.proofs.map(proof => issueDigest(proof.sha256)));
  const known = new Map(source.findings.map(finding => [finding.identity.signature, finding]));
  const seen = new Set<string>();
  const assessments = issueList(decisions.assessments, 100_000).map(value => {
    const decision = issueObject(value, ['identity', 'family', 'status', 'reason', 'occurrences', 'proofSha256s']);
    const identity = findingIdentitySchema.safeParse(decision.identity);
    const finding = identity.success ? known.get(identity.data.signature) : undefined;
    if (!identity.success || !finding || identity.data.kind !== finding.identity.kind || seen.has(identity.data.signature)) {
      throw CLIError.invalidInput('Every review identity must occur exactly once in the source export.');
    }
    if (!STATUSES.includes(decision.status as ReviewStatus) || decision.occurrences !== finding.occurrences) {
      throw CLIError.invalidInput('Review statuses must be explicit and preserve original occurrence counts.');
    }
    const proofSha256s = [...new Set(issueList(decision.proofSha256s, 32).map(issueDigest))].sort();
    if (proofSha256s.some(sha256 => !proofs.has(sha256))
      || (['confirmed-violation', 'rule-defect'].includes(String(decision.status)) && proofSha256s.length === 0)) {
      throw CLIError.invalidInput('Confirmed assessments need supplied hash-bound evidence.');
    }
    seen.add(identity.data.signature);
    return { identity: finding.identity, family: token(decision.family), status: decision.status as ReviewStatus,
      reason: token(decision.reason), proofSha256s, native: { code: finding.code, aspect: finding.aspect,
        path: finding.path, profiles: finding.profiles, occurrences: finding.occurrences,
        reportedAffectedResources: finding.reportedAffectedResources, severity: finding.reportedSeverity,
        rawSeverity: finding.rawSeverity, disposition: finding.disposition, assessment: finding.assessment } };
  });
  if (seen.size !== known.size) throw CLIError.invalidInput('The review leaves source findings unclassified.');
  assessments.sort((left, right) => left.identity.signature.localeCompare(right.identity.signature));
  const families = new Map<string, { family: string; statuses: Set<ReviewStatus>; identities: string[]; occurrences: number }>();
  for (const assessment of assessments) {
    const family = families.get(assessment.family) ?? { family: assessment.family, statuses: new Set(), identities: [], occurrences: 0 };
    family.statuses.add(assessment.status); family.identities.push(assessment.identity.signature);
    family.occurrences += assessment.native.occurrences;
    if (!Number.isSafeInteger(family.occurrences)) throw CLIError.invalidInput('Review counts exceed safe integer bounds.');
    families.set(assessment.family, family);
  }
  const recordedOccurrences = assessments.reduce((sum, finding) => sum + finding.native.occurrences, 0);
  if (!Number.isSafeInteger(recordedOccurrences)) throw CLIError.invalidInput('Review counts exceed safe integer bounds.');
  const body = { schemaVersion: 1, purpose: 'evidence-bound-finding-review', sourceRunId: source.runId,
    provenance: { findingsSha256: input.findings.sha256, evidenceSha256: input.evidence.sha256,
      decisionsSha256: issueDigest(input.decisions.sha256), proofSha256s: [...proofs].sort() }, basis,
    coverage: { exportComplete: true, runComplete, allExportedIdentitiesClassified: true,
      nativeIdentities: known.size, reviewedIdentities: assessments.length,
      recordedOccurrences,
      clinicalPopulationComplete: false, allActualDefectsDetected: false },
    families: [...families.values()].sort((left, right) => left.family.localeCompare(right.family))
      .map(family => ({ ...family, statuses: [...family.statuses].sort() })), assessments,
    limitations: ['Classifications are operator-supplied evidence assessments; hashes bind evidence but do not adjudicate its clinical truth.',
      'Review families do not establish a common cause. Original identities, severities and counts are retained.',
      'Occurrence counts, linked source documents, resource identities and clinical patients have different denominators.',
      'No precision, recall, clinical approval or historical issue closure is inferred from export completeness.'],
    mailSent: false, sourceWrites: false, approvedForSending: false };
  return { ...body, reviewDigest: hashIssueValue(body) };
}

export function renderFindingReviewMarkdown(review: ReturnType<typeof prepareFindingReview>): string {
  return [`# Befundreview · Run ${review.sourceRunId}`, '',
    `${review.coverage.reviewedIdentities} native Identitäten; ${review.coverage.recordedOccurrences} Befundvorkommen; ${review.families.length} Reviewfamilien.`,
    '', 'Vollständige Klassifikation des Exports belegt keine vollständige Fehlererkennung oder klinische Freigabe.', '',
    '| Prüffamilie | Bewertungsstatus | Native Identitäten | Vorkommen |', '|---|---|---:|---:|',
    ...review.families.map(family => `| ${family.family} | ${family.statuses.join(', ')} | ${family.identities.length} | ${family.occurrences} |`),
    '', `Review-Digest: ${review.reviewDigest}`, '', 'Mail ungesendet. Native Bewertungen und gespeicherte Läufe unverändert.', ''].join('\n');
}
