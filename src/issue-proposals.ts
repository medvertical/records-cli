import { findingIdentitySchema, type FindingIdentity } from '@records-fhir/validation-types/validation/finding-verification';
import { CLIError } from './errors.js';
import { type CorrectionArtifact } from './correction-export-input.js';
import { type WorkOrderFinding } from './correction-work-order.js';
import { hashIssueValue, issueDigest, issueList, issueObject, issueText, type IssueAnalysis } from './issue-analysis.js';

interface ProposalResponse {
  title: string;
  findings: FindingIdentity[];
  causeHypothesis: string | null;
  candidateIssueUrls: string[];
  acceptanceCriteria: string[];
}

export interface IssueProposal {
  id: string;
  revisionSha256: string;
  kind: 'new-issue-candidate' | 'existing-issue-investigation';
  proposedText: { title: string; causeHypothesis: string | null; acceptanceCriteria: string[]; authority: 'unverified-suggestion' };
  findings: WorkOrderFinding[];
  observations: { occurrences: number; affectedResources: WorkOrderFinding['affectedResources']; documentCount: null };
  confirmedIssueUrls: string[];
  candidateIssueUrls: string[];
  relatedIssueObservations: IssueAnalysis['issueCatalog'];
  review: { state: 'required'; publicationAuthorized: false; technicalResolutionVerified: false };
}

export interface IssueProposalPacket {
  schemaVersion: 1;
  purpose: 'human-review-drafts';
  generatedAt: string;
  sourceRunId: number;
  analysisDigest: string;
  responseSha256: string;
  responseOrigin: 'operator-supplied-file' | 'provider-adapter';
  reportedGenerator: { provider: string; model: string; promptVersion: string; verified: false };
  evidence: Pick<IssueAnalysis, 'sourceScope' | 'provenance' | 'coverage' | 'basis'>;
  proposals: IssueProposal[];
  deferredFindings: Array<{ finding: FindingIdentity; observation: WorkOrderFinding; confirmedIssueUrls: string[]; reason: string; authority: 'unverified-suggestion' }>;
  coverage: { inputGroups: number; proposedGroups: number; deferredGroups: number; completeAccounting: true };
  limitations: string[];
}

function selectFindings(value: unknown, known: Map<string, WorkOrderFinding>, selected: Set<string>): FindingIdentity[] {
  const identities = issueList(value, 100_000).map(value => {
    const parsed = findingIdentitySchema.safeParse(value);
    if (!parsed.success || !known.has(parsed.data.signature) || selected.has(parsed.data.signature)) {
      throw CLIError.invalidInput('Proposal finding identities must be exported and accounted for exactly once.');
    }
    selected.add(parsed.data.signature);
    return parsed.data;
  });
  return identities.sort((left, right) => left.signature.localeCompare(right.signature));
}

function parseProposal(value: unknown, known: Map<string, WorkOrderFinding>, selected: Set<string>, issueUrls: Set<string>): ProposalResponse {
  const proposal = issueObject(value, ['title', 'findings', 'causeHypothesis', 'candidateIssueUrls', 'acceptanceCriteria']);
  const findings = selectFindings(proposal.findings, known, selected);
  if (findings.length === 0) throw CLIError.invalidInput('A proposal must select at least one finding.');
  const urls = issueList(proposal.candidateIssueUrls, 200).map(value => {
    if (typeof value !== 'string' || !issueUrls.has(value)) throw CLIError.invalidInput('Candidate issues must be present in the supplied catalog or manifest.');
    return value;
  });
  if (new Set(urls).size !== urls.length) throw CLIError.invalidInput('Candidate issue references must be unique.');
  const acceptanceCriteria = issueList(proposal.acceptanceCriteria, 30).map(value => issueText(value));
  if (!acceptanceCriteria.length) throw CLIError.invalidInput('A proposal requires proposed acceptance checks.');
  return { title: issueText(proposal.title, 240), findings,
    causeHypothesis: proposal.causeHypothesis === null ? null : issueText(proposal.causeHypothesis),
    candidateIssueUrls: urls.sort(), acceptanceCriteria };
}

function observations(findings: WorkOrderFinding[]): IssueProposal['observations'] {
  const occurrences = findings.reduce((sum, finding) => sum + finding.occurrences, 0);
  const affectedResources = findings.length === 1 ? { ...findings[0].affectedResources } : {
    lowerBound: findings.reduce((maximum, finding) => Math.max(maximum, finding.affectedResources.lowerBound), 0),
    upperBound: findings.reduce((sum, finding) => sum + finding.affectedResources.upperBound, 0), exact: false,
  };
  if (![occurrences, affectedResources.lowerBound, affectedResources.upperBound].every(Number.isSafeInteger)) {
    throw CLIError.invalidInput('Proposal totals exceed safe integer bounds.');
  }
  return { occurrences, affectedResources, documentCount: null };
}

function materializeProposal(proposal: ProposalResponse, analysis: IssueAnalysis, known: Map<string, WorkOrderFinding>): IssueProposal {
  const signatures = new Set(proposal.findings.map(finding => finding.signature));
  const confirmedIssueUrls = analysis.knownAssignments.filter(issue => issue.findings.some(finding => signatures.has(finding.signature)))
    .map(issue => issue.url).sort();
  const related = new Set([...confirmedIssueUrls, ...proposal.candidateIssueUrls]);
  const body: Omit<IssueProposal, 'revisionSha256'> = {
    id: `proposal:${hashIssueValue({ analysisDigest: analysis.analysisDigest, findings: proposal.findings }).slice(0, 32)}`,
    kind: related.size ? 'existing-issue-investigation' : 'new-issue-candidate',
    proposedText: { title: proposal.title, causeHypothesis: proposal.causeHypothesis, acceptanceCriteria: proposal.acceptanceCriteria, authority: 'unverified-suggestion' },
    findings: proposal.findings.map(finding => known.get(finding.signature)!),
    observations: observations(proposal.findings.map(finding => known.get(finding.signature)!)),
    confirmedIssueUrls, candidateIssueUrls: proposal.candidateIssueUrls,
    relatedIssueObservations: analysis.issueCatalog.filter(issue => related.has(issue.url)),
    review: { state: 'required', publicationAuthorized: false, technicalResolutionVerified: false },
  };
  return { ...body, revisionSha256: hashIssueValue(body) };
}

export function buildIssueProposals(analysis: IssueAnalysis, responseArtifact: CorrectionArtifact, generatedAt = new Date().toISOString()): IssueProposalPacket {
  const { analysisDigest, ...boundAnalysis } = analysis;
  if (hashIssueValue(boundAnalysis) !== analysisDigest) throw CLIError.invalidInput('The analysis changed after its digest was calculated.');
  const response = issueObject(responseArtifact.value, ['schemaVersion', 'analysisDigest', 'generator', 'proposals', 'deferredFindings']);
  if (response.schemaVersion !== 1 || issueDigest(response.analysisDigest) !== analysis.analysisDigest) {
    throw CLIError.invalidInput('Proposal response does not match the current analysis digest.');
  }
  if (!Number.isFinite(Date.parse(generatedAt))) throw CLIError.invalidInput('Proposal generation time is invalid.');
  const known = new Map(analysis.findings.map(finding => [finding.identity.signature, finding]));
  const issueUrls = new Set([...analysis.knownAssignments.map(issue => issue.url), ...analysis.issueCatalog.map(issue => issue.url)]);
  const selected = new Set<string>();
  const parsed = issueList(response.proposals, 200).map(value => parseProposal(value, known, selected, issueUrls));
  const deferredFindings = issueList(response.deferredFindings, 100_000).map(value => {
    const deferred = issueObject(value, ['finding', 'reason']);
    const [finding] = selectFindings([deferred.finding], known, selected);
    return { finding, observation: known.get(finding.signature)!,
      confirmedIssueUrls: analysis.knownAssignments.filter(issue => issue.findings.some(member => member.signature === finding.signature)).map(issue => issue.url).sort(),
      reason: issueText(deferred.reason), authority: 'unverified-suggestion' as const };
  });
  if (selected.size !== known.size) throw CLIError.invalidInput('The response omits finding groups. Propose or explicitly defer every input identity.');
  const generator = issueObject(response.generator, ['provider', 'model', 'promptVersion']);
  return {
    schemaVersion: 1, purpose: 'human-review-drafts', generatedAt, sourceRunId: analysis.sourceRunId,
    analysisDigest: analysis.analysisDigest, responseSha256: issueDigest(responseArtifact.sha256), responseOrigin: 'operator-supplied-file',
    reportedGenerator: { provider: issueText(generator.provider, 120), model: issueText(generator.model, 120), promptVersion: issueText(generator.promptVersion, 120), verified: false },
    evidence: { sourceScope: analysis.sourceScope, provenance: analysis.provenance, coverage: analysis.coverage, basis: analysis.basis },
    proposals: parsed.map(proposal => materializeProposal(proposal, analysis, known)), deferredFindings,
    coverage: { inputGroups: known.size, proposedGroups: parsed.reduce((sum, proposal) => sum + proposal.findings.length, 0),
      deferredGroups: deferredFindings.length, completeAccounting: true },
    limitations: [...analysis.limitations,
      'All model text, including titles, proposed causes, acceptance checks and deferral reasons, remains an unverified suggestion. Structural checks do not verify its meaning.',
      'Structured model-supplied counts, evidence, source paths, approvals and resolution states are not accepted. Observations are derived from the supplied analysis; assertions inside free text still require human review.',
      'An existing closed issue is an investigation reference, not a verified regression. No issues are published, reopened or closed.',
      'Changed evidence changes the analysis digest; changed proposal content changes its revision hash. Human review is required for the resulting revision.',
    ],
  };
}
