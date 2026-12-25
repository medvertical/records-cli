import { describe, expect, it, afterEach, vi } from "vitest";
import { buildIssueProposals } from "../src/issue-proposals.js";
import { renderIssueProposalsMarkdown, renderIssueAnalysisMarkdown } from "../src/issue-proposal-markdown.js";
import { prepareIssueAnalysis } from "../src/issue-analysis.js";
import { artifact, assignedUrl, candidateUrl, findingsExport, firstIdentity, prepare, response, secondIdentity, thirdIdentity, catalog, manifest } from "./issue-proposal-fixtures.js";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProgram } from "../src/index.js";
import { saveLocalPacket } from "../src/local-packet.js";
import { executeIssueProposalAdapter, IssueProposalExecutionFailure, prepareIssueProposalRequest, type IssueProposalAdapter } from "../src/issue-proposal-execution.js";

describe("issue-proposals", () => {
const generatedAt = '2026-10-09T20:00:00.000Z';
function build(value: unknown = response()) { return buildIssueProposals(prepare(), artifact(value), generatedAt); }

describe('grounded issue proposals', () => {
  it('derives observations and preserves confirmed assignments separately from suggested relationships', () => {
    const packet = build();
    expect(packet.coverage).toEqual({ inputGroups: 3, proposedGroups: 2, deferredGroups: 1, completeAccounting: true });
    expect(packet.proposals[0]).toMatchObject({ kind: 'existing-issue-investigation', confirmedIssueUrls: [assignedUrl], candidateIssueUrls: [],
      observations: { occurrences: 4, affectedResources: { lowerBound: 2, upperBound: 2, exact: false }, documentCount: null },
      review: { state: 'required', publicationAuthorized: false, technicalResolutionVerified: false } });
    expect(packet.proposals[1]).toMatchObject({ kind: 'existing-issue-investigation', confirmedIssueUrls: [], candidateIssueUrls: [candidateUrl], relatedIssueObservations: [{ state: 'closed' }] });
    expect(packet.reportedGenerator.verified).toBe(false);
    expect(packet.responseOrigin).toBe('operator-supplied-file');
    expect(packet.deferredFindings[0]).toMatchObject({ finding: thirdIdentity, observation: { occurrences: 2 }, confirmedIssueUrls: [] });
    expect(JSON.stringify(packet)).not.toMatch(/PRIVATE_|private-id|sampleMessage|sampleDetails/);
  });

  it('makes an unassigned finding a new candidate without inventing an existing issue', () => {
    const value = response(); value.proposals[1].candidateIssueUrls = [];
    expect(build(value).proposals[1]).toMatchObject({ kind: 'new-issue-candidate', confirmedIssueUrls: [], candidateIssueUrls: [] });
  });

  it('supports a shared-cause suggestion without treating resource overlap or document counts as proven', () => {
    const value = response(); value.proposals = [{ ...value.proposals[0], findings: [firstIdentity, secondIdentity] }];
    const packet = build(value);
    expect(packet.proposals[0].observations).toEqual({ occurrences: 7, affectedResources: { lowerBound: 3, upperBound: 5, exact: false }, documentCount: null });
    expect(packet.proposals[0].proposedText.authority).toBe('unverified-suggestion');
  });

  it.each(['stale-input', 'omitted-group', 'duplicate-group', 'invented-identity', 'invented-issue', 'empty-proposal', 'duplicate-issue', 'extra-identity-field'] as const)('rejects %s responses', defect => {
    const value = response();
    if (defect === 'stale-input') value.analysisDigest = 'f'.repeat(64);
    if (defect === 'omitted-group') value.deferredFindings = [];
    if (defect === 'duplicate-group') value.deferredFindings[0].finding = firstIdentity;
    if (defect === 'invented-identity') value.proposals[0].findings = [{ kind: 'logical', signature: `logical:${'f'.repeat(32)}` }];
    if (defect === 'invented-issue') value.proposals[0].candidateIssueUrls = ['https://github.com/example/synthetic/issues/999'];
    if (defect === 'empty-proposal') value.proposals[0].findings = [];
    if (defect === 'duplicate-issue') value.proposals[1].candidateIssueUrls.push(candidateUrl);
    if (defect === 'extra-identity-field') Object.assign(value.proposals[0].findings[0], { payload: 'PRIVATE_SECRET' });
    expect(() => build(value)).toThrow();
  });

  it.each(['occurrences', 'observedBehavior', 'sourceHints', 'approved', 'technicalResolutionVerified'] as const)('rejects model-supplied %s instead of promoting it to evidence', field => {
    const value = response(); Object.assign(value.proposals[0], { [field]: 'fabricated' });
    expect(() => build(value)).toThrow();
  });

  it('binds a stable proposal identifier to selected evidence and a revision hash to proposed text', () => {
    const first = build();
    const changed = response(); changed.proposals[0].title = 'Edited title';
    const second = build(changed);
    expect(second.proposals[0].id).toBe(first.proposals[0].id);
    expect(second.proposals[0].revisionSha256).not.toBe(first.proposals[0].revisionSha256);
    expect(second.proposals[0].review.state).toBe('required');
  });

  it('renders readable facts, safely escaped suggested text and the complete JSON without fence breakout', () => {
    const value = response(); value.proposals[0].title = '### <img src=x> [link](javascript:alert(1))';
    value.proposals[0].causeHypothesis = '```\n<script>bad()</script>\n```';
    const packet = build(value), markdown = renderIssueProposalsMarkdown(packet);
    expect(markdown).toContain('### Observed validation findings');
    expect(markdown).toContain('Suggested title: \\#\\#\\# \\<img');
    expect(markdown).toContain('A new regression is not verified.');
    const encoded = markdown.match(/(`{3,})json\n([\s\S]+)\n\1\n$/)?.[2];
    expect(JSON.parse(encoded!)).toEqual(packet);
  });

  it('rejects an analysis mutated after content binding', () => {
    const analysis = prepare(); analysis.findings[0].occurrences++;
    expect(() => buildIssueProposals(analysis, artifact(response()))).toThrow(/changed after/);
  });

  it('accounts for entirely deferred findings without pretending to have produced tickets', () => {
    const value = response(); value.proposals = [];
    value.deferredFindings = [firstIdentity, secondIdentity, thirdIdentity].map(finding => ({ finding, reason: 'Further investigation required.' }));
    expect(build(value).coverage).toEqual({ inputGroups: 3, proposedGroups: 0, deferredGroups: 3, completeAccounting: true });
  });

  it('renders valid unescaped GitHub issue URLs as clickable Markdown autolinks', () => {
    const synderaiAssigned = 'https://github.com/hl7-eu/SYNDERAI/issues/157';
    const synderaiCandidate = 'https://github.com/hl7-eu/SYNDERAI/issues/158';
    const synderaiDeferred = 'https://github.com/hl7-eu/SYNDERAI/issues/159';
    const customManifest = {
      schemaVersion: 1,
      issues: [
        { url: synderaiAssigned, sourceRunId: 10, findings: [firstIdentity] },
        { url: synderaiDeferred, sourceRunId: 10, findings: [thirdIdentity] },
      ],
    };
    const customCatalog = {
      schemaVersion: 1,
      issues: [{
        url: synderaiCandidate, title: 'ServiceRequest example.org identifier', state: 'open',
        observedAt: '2026-11-25', sourceHints: [{ file: 'getters/labobservations.php', sha256: 'c'.repeat(64) }],
      }],
    };
    const analysis = prepareIssueAnalysis({
      findings: artifact(findingsExport),
      manifest: artifact(customManifest),
      catalog: artifact(customCatalog),
    });
    const value = response(analysis.analysisDigest);
    value.proposals[1].candidateIssueUrls = [synderaiCandidate];
    const packet = buildIssueProposals(analysis, artifact(value), generatedAt);
    const markdown = renderIssueProposalsMarkdown(packet);

    expect(markdown).toContain(`- Confirmed finding assignment: ${synderaiAssigned}`);
    expect(markdown).toContain(`- Suggested relationship, human review required: ${synderaiCandidate}`);
    expect(markdown).toContain(`: ${synderaiCandidate} — open.`);
    expect(markdown).toContain(`assigned issues: ${synderaiDeferred})`);
    expect(markdown).not.toContain('https://github\\.com');
    expect(markdown).not.toContain('hl7\\-eu');
  });

  it('rejects numeric overflow across otherwise individually valid groups', () => {
    const source = structuredClone(findingsExport);
    source.groups[0].occurrences = Number.MAX_SAFE_INTEGER;
    source.groups[1].occurrences = Number.MAX_SAFE_INTEGER;
    const analysis = prepareIssueAnalysis({ findings: artifact(source) });
    const value = response(analysis.analysisDigest);
    value.proposals = [{ ...value.proposals[0], findings: [firstIdentity, secondIdentity], candidateIssueUrls: [] }];
    expect(() => buildIssueProposals(analysis, artifact(value))).toThrow(/safe integer/);
  });
});
});
describe("issue-analysis", () => {
describe('offline issue analysis input', () => {
  it('keeps all identities, observed counts, dispositions, hashed candidate locations and incomplete basis', () => {
    const analysis = prepare();
    expect(analysis.coverage).toEqual({ format: 'issue-groups', exportComplete: true, runComplete: null, unknownIdentities: 0, findingGroups: 3 });
    expect(analysis.sourceScope).toEqual({ serverId: 409, environment: null });
    expect(analysis.findings.find(finding => finding.identity.signature === firstIdentity.signature)).toMatchObject({
      occurrences: 4, affectedResources: { lowerBound: 2, upperBound: 2, exact: false },
      paths: ['Bundle.entry[2].resource.status'], reportedSeverities: ['error'], rawSeverities: ['warning'], dispositions: ['published'], assessments: ['data-finding'],
    });
    expect(analysis.basis.missing).toContain('frozen-run-snapshot');
    expect(analysis.knownAssignments).toEqual(manifest.issues);
    expect(analysis.issueCatalog[0]).toMatchObject({ state: 'closed', sourceHints: [{ confidence: 'candidate' }] });
    expect(JSON.stringify(analysis)).not.toMatch(/PRIVATE_|private-id|sampleMessage|sampleDetails/);
    const markdown = renderIssueAnalysisMarkdown(analysis);
    expect(markdown).toContain('Account for every finding identity exactly once');
    expect(markdown).toContain('"promptVersion": "records-metadata-investigations-v3"');
  });

  it('has stable content binding and changes when an original source artifact or catalog changes', () => {
    expect(prepare().analysisDigest).toBe(prepare().analysisDigest);
    const changed = structuredClone(findingsExport); changed.groups[0].occurrences++;
    expect(prepareIssueAnalysis({ findings: artifact(changed), manifest: artifact(manifest), catalog: artifact(catalog) }).analysisDigest).not.toBe(prepare().analysisDigest);
    const changedCatalog = structuredClone(catalog); changedCatalog.issues[0].state = 'open';
    expect(prepareIssueAnalysis({ findings: artifact(findingsExport), manifest: artifact(manifest), catalog: artifact(changedCatalog) }).analysisDigest).not.toBe(prepare().analysisDigest);
  });

  it.each([
    { occurrences: 471, affectedResources: 4439 },
    { occurrences: 1, affectedResources: 24 },
  ])('preserves DQA cohort impact independently of occurrence counts (%#)', counts => {
    const source = structuredClone(findingsExport);
    Object.assign(source.groups[2], counts);
    const analysis = prepareIssueAnalysis({ findings: artifact(source) });
    expect(analysis.findings.find(finding => finding.identity.kind === 'data-quality')).toMatchObject({
      occurrences: counts.occurrences,
      affectedResources: { lowerBound: counts.affectedResources, upperBound: counts.affectedResources, exact: false },
    });
  });

  it.each([undefined, 'data-quality'])('rejects inflated FHIR impact regardless of aspect (%s)', aspect => {
    const source = structuredClone(findingsExport);
    Object.assign(source.groups[0], { affectedResources: 5, aspect });
    expect(() => prepareIssueAnalysis({ findings: artifact(source) })).toThrow('Affected-resource count exceeds occurrences.');
  });

  it.each(['truncated', 'unknown-identity', 'duplicate-identity', 'false-complete', 'negative-count'] as const)('rejects %s coverage', defect => {
    const source = structuredClone(findingsExport);
    if (defect === 'truncated') { source.summary.exportComplete = false; source.summary.truncated = true; }
    if (defect === 'unknown-identity') source.groups[0].findingIdentity.signature = 'unknown';
    if (defect === 'duplicate-identity') source.groups[1].findingIdentity = firstIdentity;
    if (defect === 'false-complete') source.summary.totalGroups++;
    if (defect === 'negative-count') source.groups[0].occurrences = -1;
    expect(() => prepareIssueAnalysis({ findings: artifact(source) })).toThrow();
  });

  it.each(['wrong-run', 'missing-identity'] as const)('rejects %s issue assignments', defect => {
    const selected = structuredClone(manifest);
    if (defect === 'wrong-run') selected.issues[0].sourceRunId = 99;
    else selected.issues[0].findings[0].signature = `logical:${'f'.repeat(32)}`;
    expect(() => prepareIssueAnalysis({ findings: artifact(findingsExport), manifest: artifact(selected) })).toThrow();
  });

  it('groups multiple row occurrences without leaking source IDs or merging different finding identities', () => {
    const rows = { meta: { runId: 10, partialRun: false }, issues: [
      { findingIdentity: firstIdentity, fhirId: 'private-id', resourceType: 'Observation', code: 'test', canonicalPath: 'Observation.valueQuantity', raw: { severity: 'error' } },
      { findingIdentity: firstIdentity, fhirId: 'private-id', resourceType: 'Observation', code: 'test', canonicalPath: 'Observation.valueQuantity' },
    ], summary: { totalIssues: 2, exportComplete: true, truncated: false } };
    const analysis = prepareIssueAnalysis({ findings: artifact(rows) });
    expect(analysis.coverage).toMatchObject({ findingGroups: 1, runComplete: true });
    expect(analysis.findings[0]).toMatchObject({ occurrences: 2, affectedResources: { lowerBound: 1, upperBound: 1, exact: true } });
    expect(JSON.stringify(analysis)).not.toContain('private-id');
  });

  it('preserves active and suppressed dispositions from the raw run export without inferring missing values', () => {
    const dispositions = ['active', 'suppressed', undefined, 'unsupported'] as const;
    const source = {
      meta: { runId: 10, partialRun: false, mode: 'raw' },
      issues: dispositions.map((disposition, index) => ({
        findingIdentity: { kind: 'logical', signature: `logical:${String(index + 1).repeat(32)}` },
        resourceType: 'Bundle', fhirId: 'private-id', code: 'reference-target-profile-noncompliant',
        canonicalPath: 'Bundle.entry[1].resource.subject', severity: 'error',
        raw: { severity: 'error' }, effective: { severity: 'error', disposition },
      })),
      summary: { totalIssues: dispositions.length, exportComplete: true, truncated: false },
    };
    const analysis = prepareIssueAnalysis({ findings: artifact(source) });
    expect(analysis.findings.map(finding => finding.dispositions)).toEqual([
      ['active'], ['suppressed'], ['unknown'], ['unknown'],
    ]);
    expect(analysis.findings.every(finding => finding.rawSeverities.join() === 'error')).toBe(true);
    expect(JSON.stringify(analysis)).not.toContain('private-id');
  });

  it.each([
    { schemaVersion: 1, issues: [{ ...catalog.issues[0], approved: true }] },
    { schemaVersion: 1, issues: [{ ...catalog.issues[0], sourceHints: [{ file: '../secret', sha256: null }] }] },
    { schemaVersion: 1, issues: [{ ...catalog.issues[0], sourceHints: [{ ...catalog.issues[0].sourceHints[0], confidence: 'confirmed' }] }] },
    { schemaVersion: 1, issues: [{ ...catalog.issues[0], observedAt: 'yesterday' }] },
    { schemaVersion: 1, issues: [{ ...catalog.issues[0], url: 'https://user:SECRET@example.test/org/repo/issues/1' }] },
    { schemaVersion: 1, issues: [catalog.issues[0], catalog.issues[0]] },
    { schemaVersion: 1, issues: new Array(1) },
  ])('rejects unsafe or fabricated catalog metadata (%#)', value => {
    expect(() => prepareIssueAnalysis({ findings: artifact(findingsExport), catalog: artifact(value) })).toThrow();
  });

  it('accepts complete empty exports without asserting that a missing full run succeeded', () => {
    const source = { ...findingsExport, groups: [], summary: { totalGroups: 0, exportedGroups: 0, exportComplete: true, truncated: false } };
    const analysis = prepareIssueAnalysis({ findings: artifact(source) });
    expect(analysis.findings).toEqual([]);
    expect(analysis.coverage.runComplete).toBeNull();
  });

  it.each([
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: 'fail' }, true],
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: 'pass' }, true],
    [{ runId: 10, lifecycleStatus: 'completed' }, true],
    [{ runId: 10, lifecycle_status: 'completed' }, true],
    [{ runId: 10, lifecycle: 'stopped' }, false],
    [{ runId: 10, passFailStatus: 'running' }, false],
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: null }, null],
    [{ runId: 10 }, null],
  ] as const)('derives coverage.runComplete from bound evidence runDetails %j', (runDetails, expected) => {
    const analysis = prepareIssueAnalysis({
      findings: artifact(findingsExport),
      evidence: artifact({ runDetails }),
    });
    expect(analysis.coverage.runComplete).toBe(expected);
  });
});
});
describe("issue-proposal-commands", () => {
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); process.exitCode = 0; });

describe('offline proposal CLI handoff', () => {
  it('prepares and consumes metadata/response locally, retains drafts with private permissions and prevents overwrite', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'records-proposals-'));
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected external call'));
    vi.stubEnv('RECORDS_AUTH_TOKEN', '');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      writeFileSync(join(folder, 'findings.json'), JSON.stringify(findingsExport));
      writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
      writeFileSync(join(folder, 'catalog.json'), JSON.stringify(catalog));
      const inputs = ['--findings', join(folder, 'findings.json'), '--manifest', join(folder, 'manifest.json'), '--catalog', join(folder, 'catalog.json')];
      await createProgram().parseAsync(['node', 'records', '--json', 'prepare-issue-analysis', ...inputs, '--output', join(folder, 'analysis')]);
      expect(process.exitCode).toBe(2);
      const analysis = JSON.parse(readFileSync(join(folder, 'analysis.json'), 'utf8'));
      writeFileSync(join(folder, 'response.json'), JSON.stringify(response(analysis.analysisDigest)));
      const args = ['node', 'records', '--json', 'export-issue-proposals', ...inputs, '--response', join(folder, 'response.json'), '--output', join(folder, 'drafts')];
      await createProgram().parseAsync(args);
      expect(process.exitCode).toBe(2);
      const before = readFileSync(join(folder, 'drafts.json'), 'utf8');
      const packet = JSON.parse(before);
      expect(packet.coverage).toMatchObject({ proposedGroups: 2, deferredGroups: 1, completeAccounting: true });
      expect(readFileSync(join(folder, 'drafts.md'), 'utf8')).toContain(JSON.stringify(packet, null, 2));
      expect(statSync(join(folder, 'drafts.json')).mode & 0o777).toBe(0o600);
      await createProgram().parseAsync(args);
      expect(process.exitCode).toBe(3);
      expect(readFileSync(join(folder, 'drafts.json'), 'utf8')).toBe(before);
      const changed = structuredClone(findingsExport); changed.groups[0].occurrences++;
      writeFileSync(join(folder, 'findings.json'), JSON.stringify(changed));
      await createProgram().parseAsync([...args.slice(0, -1), join(folder, 'changed')]);
      expect(process.exitCode).toBe(3);
      expect(existsSync(join(folder, 'changed.json'))).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('rejects invalid response input without persisting a draft or echoing the private input', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'records-invalid-proposal-'));
    const logged = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      writeFileSync(join(folder, 'findings.json'), JSON.stringify(findingsExport));
      writeFileSync(join(folder, 'response.json'), JSON.stringify({ approved: 'PRIVATE_API_SECRET' }));
      await createProgram().parseAsync(['node', 'records', '--json', 'export-issue-proposals', '--findings', join(folder, 'findings.json'),
        '--response', join(folder, 'response.json'), '--output', join(folder, 'drafts')]);
      expect(process.exitCode).toBe(3);
      expect(existsSync(join(folder, 'drafts.json'))).toBe(false);
      expect(JSON.stringify(logged.mock.calls)).not.toContain('PRIVATE_API_SECRET');
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });

  it('preserves an existing Markdown file and removes only the newly created JSON when the second write fails', () => {
    const folder = mkdtempSync(join(tmpdir(), 'records-packet-collision-'));
    try {
      const prefix = join(folder, 'drafts'); writeFileSync(prefix + '.md', 'keep existing');
      expect(() => saveLocalPacket(prefix, '{}', 'new content')).toThrow();
      expect(existsSync(prefix + '.json')).toBe(false);
      expect(readFileSync(prefix + '.md', 'utf8')).toBe('keep existing');
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});
});
describe("issue-proposal-execution", () => {
function adapter(value = response()): IssueProposalAdapter {
  value.generator = { provider: 'synthetic-fixture', model: 'no-model', promptVersion: 'records-metadata-investigations-v3' };
  return { ...value.generator, executionKind: 'fixture', invoke: async () => Buffer.from(JSON.stringify(value)) };
}
describe('bounded metadata-only proposal execution', () => {
  it('excludes free text, sample IDs, catalog instructions and source contents from the request', () => {
    const analysis = prepare();
    const request = prepareIssueProposalRequest(analysis);
    expect(request).toMatchObject({ clinicalInputsIncluded: false, publicationAuthorized: false, humanReviewRequired: true });
    expect(request.input.findings).toHaveLength(analysis.findings.length);
    expect(request.input.findings[0].carrierResourceTypes).toEqual(['Bundle']);
    expect(request.input.findings[0].profiles).not.toContain(expect.stringContaining('PRIVATE_API_SECRET'));
    for (const finding of request.input.findings) expect(finding).not.toHaveProperty('sampleResourceRefs');
    expect(JSON.stringify(request)).not.toContain('suggestions'); expect(JSON.stringify(request)).not.toContain('sourceHints');
  });
  it('preserves complete accounting, records the adapter origin and never calls a fixture real AI', async () => {
    const result = await executeIssueProposalAdapter(prepare(), adapter());
    expect(result.packet.coverage.completeAccounting).toBe(true);
    expect(result.packet.responseOrigin).toBe('provider-adapter');
    expect(result.packet.reportedGenerator.verified).toBe(false);
    expect(result.execution).toMatchObject({ executionKind: 'fixture', externalAiCalled: false, rawResponseStored: false, publicationAuthorized: false });
  });
  it('rejects omitted identities and discards the exact raw response buffer', async () => {
    const value = response(); value.deferredFindings = [];
    const provider = adapter(value), bytes = await provider.invoke(prepareIssueProposalRequest(prepare()), new AbortController().signal);
    provider.invoke = async () => bytes;
    await expect(executeIssueProposalAdapter(prepare(), provider)).rejects.toBeInstanceOf(IssueProposalExecutionFailure);
    expect(bytes.every(byte => byte === 0)).toBe(true);
  });
  it('does not invoke a provider when input changed after its content digest', async () => {
    const analysis = prepare(); analysis.findings[0].occurrences++;
    await expect(executeIssueProposalAdapter(analysis, adapter())).rejects.toThrow('unchanged');
  });
  it('times out an uncooperative adapter without claiming it has stopped', async () => {
    const provider = adapter(); provider.invoke = async () => new Promise(() => {});
    try { await executeIssueProposalAdapter(prepare(), provider, { timeoutMs: 5 }); expect.unreachable(); }
    catch (error) { expect(error).toBeInstanceOf(IssueProposalExecutionFailure);
      expect((error as IssueProposalExecutionFailure).receipt).toMatchObject({ status: 'stopped', adapterSettled: false, rawResponseStored: false }); }
  });
  it('wipes a late result after cancellation instead of retaining it', async () => {
    const bytes = Buffer.from('late provider output'), provider = adapter();
    let resolve: (bytes: Buffer) => void = () => {};
    provider.invoke = () => new Promise(done => { resolve = done; });
    await expect(executeIssueProposalAdapter(prepare(), provider, { timeoutMs: 5 })).rejects.toBeInstanceOf(IssueProposalExecutionFailure);
    resolve(bytes); await new Promise(done => setTimeout(done, 0)); expect(bytes.every(byte => byte === 0)).toBe(true);
  });
  it('preserves the underlying root-cause error message and cause on failure while wiping raw bytes', async () => {
    const provider = adapter();
    provider.invoke = async () => { throw new Error('Ollama HTTP 503: model loading'); };
    try {
      await executeIssueProposalAdapter(prepare(), provider);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(IssueProposalExecutionFailure);
      expect((error as Error).message).toContain('Ollama HTTP 503: model loading');
      expect((error as Error).cause).toBeInstanceOf(Error);
      expect(((error as Error).cause as Error).message).toBe('Ollama HTTP 503: model loading');
    }

    const mismatched = response();
    mismatched.generator = { provider: 'synthetic-fixture', model: 'wrong-model', promptVersion: 'records-metadata-investigations-v3' };
    const bytes = Buffer.from(JSON.stringify(mismatched));
    const mismatchProvider: IssueProposalAdapter = {
      provider: 'synthetic-fixture', model: 'no-model', executionKind: 'fixture', invoke: async () => bytes,
    };
    await expect(executeIssueProposalAdapter(prepare(), mismatchProvider)).rejects.toThrow(/does not match the adapter/);
    expect(bytes.every(byte => byte === 0)).toBe(true);
  });
});
});
