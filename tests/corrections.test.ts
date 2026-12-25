import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCorrectionArtifact } from "../src/correction-export-input.js";
import { createHash } from "node:crypto";
import { inspectCorrectionLocation } from "../src/correction-locations.js";
import { buildCorrectionWorkOrders, renderCorrectionWorkOrdersMarkdown, type CorrectionWorkOrderPacket } from "../src/correction-work-order.js";
import { fileURLToPath } from "node:url";
import { createProgram } from "../src/index.js";
import { prepareFindingReview, renderFindingReviewMarkdown } from "../src/finding-review.js";
import { artifact, findingsExport, firstIdentity } from "./issue-proposal-fixtures.js";
import { parseGitHubFindingManifest } from "../src/github-finding-manifest.js";
import { verifyFindingsRequestSchema, type FindingIdentity, type FindingVerificationStatus } from "@records-fhir/validation-types/validation/finding-verification";
import { verifyGitHubFindings } from "../src/verify-findings.js";

describe("correction-artifact-file", () => {
const directories: string[] = [];
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'records-review-artifact-')); directories.push(directory);
  const file = join(directory, 'metadata.json'); writeFileSync(file, '{"schemaVersion":1}');
  return { directory, file };
}
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

describe('bounded correction artifact inputs', () => {
  it('reads a regular JSON file and binds its actual bytes', () => {
    const { file } = fixture();
    expect(readCorrectionArtifact(file)).toMatchObject({ value: { schemaVersion: 1 }, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });
  it('rejects malformed UTF-8 instead of silently replacing bytes inside JSON strings', () => {
    const { file } = fixture();
    writeFileSync(file, Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]));
    expect(() => readCorrectionArtifact(file)).toThrow('UTF-8 JSON');
    writeFileSync(file, '{"label":"Prüfbasis"}');
    expect(readCorrectionArtifact(file).value).toEqual({ label: 'Prüfbasis' });
  });
  it('rejects a symlink to otherwise valid input', () => {
    const { directory, file } = fixture(), link = join(directory, 'link.json'); symlinkSync(file, link);
    expect(() => readCorrectionArtifact(link)).toThrow('without symlinks');
  });
  it('rejects directories and oversized inputs before parsing', () => {
    const { directory, file } = fixture();
    expect(() => readCorrectionArtifact(directory)).toThrow();
    expect(() => readCorrectionArtifact(file, 1)).toThrow();
  });
});
});
describe("correction-locations", () => {
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const identity = { kind: 'logical', signature: `logical:${'a'.repeat(32)}` };
function packet(path: string, occurrences = 336) {
  const source = { filters: { runId: 10 }, groups: [{ ...identity, canonicalPath: path, resourceType: 'Bundle',
    occurrences, affectedResources: occurrences }], summary: { totalGroups: 1, exportedGroups: 1, exportComplete: true, truncated: false } };
  return buildCorrectionWorkOrders({ findings: { value: source, sha256: hash('source') }, manifest: {
    value: { schemaVersion: 1, issues: [{ url: 'https://github.com/example/synthetic/issues/127', sourceRunId: 10, findings: [identity] }] }, sha256: hash('manifest') },
    generatedAt: '2026-10-09T00:00:00.000Z' });
}
describe('hashed embedded-resource correction locations', () => {
  it('keeps a strict Encounter annotation as a candidate with the shared identity hash contract', () => {
    expect(inspectCorrectionLocation('Bundle.entry[2].resource/*Encounter/private-encounter-id*/.status')).toEqual({
      path: 'Bundle.entry[2].resource.status', annotationCoverage: 'complete-syntactic', unparsedResourceAnnotations: 0,
      embeddedResourceHints: [{ origin: 'canonical-path-annotation', confidence: 'candidate', scope: 'embedded-resource',
        identityHashContract: 'sha256(resourceType/id)', resourceType: 'Encounter',
        resourceIdentitySha256: hash('Encounter/private-encounter-id'), elementPath: 'Bundle.entry[2].resource' }],
    });
  });
  it('retains distinct nested hints and deduplicates repeated annotations at the same element', () => {
    const location = inspectCorrectionLocation('Bundle.entry[2].resource/*Encounter/first*//*Encounter/first*/.contained[0]/*Medication/second*/.code');
    expect(location.embeddedResourceHints).toHaveLength(2); expect(location.annotationCoverage).toBe('complete-syntactic');
    expect(location.embeddedResourceHints[1]).toMatchObject({ resourceType: 'Medication', elementPath: 'Bundle.entry[2].resource.contained[0]' });
    expect(location.embeddedResourceHints.map(hint => hint.resourceIdentitySha256)).toEqual([hash('Encounter/first'), hash('Medication/second')]);
  });
  it.each(['Patient/../../secret', 'Patient/id?secret=value', 'Patient/id with clinical text', 'Patient/', 'patient/id', 'Patient/' + 'x'.repeat(65), 'PRIVATE_NAME secret'])('discards unsupported annotation syntax %s without exposing its text', annotation => {
      const location = inspectCorrectionLocation(`Bundle.entry[2].resource/*${annotation}*/.status`);
      expect(location).toMatchObject({ path: 'Bundle.entry[2].resource.status', embeddedResourceHints: [], annotationCoverage: 'partial-syntactic', unparsedResourceAnnotations: 1 });
      expect(JSON.stringify(location)).not.toContain(annotation);
    });
  it.each(['Patient/*Patient/id*/.name', 'Bundle.entry[2].resource/*Encounter/id*/.name.where(given=\'PRIVATE_NAME\')', 'x'.repeat(8193), null])('does not infer embedded membership from an unsupported or unbounded location', path => {
      expect(inspectCorrectionLocation(path).embeddedResourceHints).toEqual([]);
    });
  it('keeps a bound explicit rather than silently accepting an arbitrary number of hints', () => {
    const location = inspectCorrectionLocation('Bundle' + Array.from({ length: 17 }, (_, i) => `.resource/*Encounter/id-${i}*/`).join(''));
    expect(location.embeddedResourceHints).toHaveLength(16); expect(location.unparsedResourceAnnotations).toBe(1);
    expect(location.annotationCoverage).toBe('partial-syntactic');
  });
  it('never promotes the single grouped sample to 336 document members or changed resource bounds', () => {
    const result = packet('Bundle.entry[2].resource/*Encounter/private-encounter-id*/.status');
    const finding = result.orders[0].findings[0];
    expect(finding).toMatchObject({ occurrences: 336, affectedResources: { lowerBound: 336, upperBound: 336, exact: false },
      embeddedResourceHintsAreMembershipProof: false, sampleResourceRefs: [], locationIncomplete: true });
    expect(finding.embeddedResourceHints).toHaveLength(1); expect(result.orders[0].documentCount).toBeNull();
    expect(result.coverage.runComplete).toBeNull();
    expect(JSON.stringify(result)).not.toContain('private-encounter-id'); expect(renderCorrectionWorkOrdersMarkdown(result)).toContain(JSON.stringify(result, null, 2));
  });
  it('keeps an invalid path unavailable without pretending its discarded annotation is parsed', () => {
    const location = inspectCorrectionLocation('Bundle.entry[2].resource/*Encounter/id*/.where(code=\'PRIVATE_CODE\')');
    expect(location).toEqual({ path: null, embeddedResourceHints: [], annotationCoverage: 'unavailable', unparsedResourceAnnotations: 1 });
    expect(JSON.stringify(location)).not.toContain('PRIVATE_CODE');
  });
});
});
describe("correction-work-order", () => {
const first = { kind: 'logical', signature: `logical:${'a'.repeat(32)}` };
const second = { kind: 'data-quality', signature: 'dqa:ehds-lab-readiness@2.0.1:eu-lab-bundle-profile' };
const url = 'https://github.com/example/synthetic/issues/127';
const manifest = { schemaVersion: 1, issues: [{ url, sourceRunId: 10, findings: [first, second] }] };
const grouped = {
  meta: { version: '1.0', aggregation: 'issue-groups', redacted: false }, filters: { runId: 10 },
  groups: [
    { signature: first.signature, code: 'structural-cardinality-min', canonicalPath: 'Bundle.entry[2].resource/*Patient/private-person-id*/.name',
      occurrences: 4, affectedResources: 2, resourceType: 'Bundle', severity: 'error',
      sampleMessage: 'PRIVATE_PATIENT_NAME', sampleDetails: { secret: 'PRIVATE_API_SECRET', resource: { name: 'PRIVATE_PATIENT_NAME' } },
      profiles: ['http://secret:PRIVATE_API_SECRET@example.test/private?token=PRIVATE_API_SECRET'] },
    { signature: second.signature, code: 'eu-lab-bundle-profile', canonicalPath: 'Bundle.meta.profile',
      occurrences: 3, affectedResources: 3, resourceType: 'Bundle', severity: 'warning' },
  ], summary: { totalGroups: 2, exportedGroups: 2, exportComplete: true, truncated: false },
};

function artifact(value: unknown) {
  return { value, sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}
function build(findings: unknown = grouped, overrides: Partial<Parameters<typeof buildCorrectionWorkOrders>[0]> = {}) {
  return buildCorrectionWorkOrders({ findings: artifact(findings), manifest: artifact(manifest), generatedAt: '2026-10-08T00:00:00.000Z', ...overrides });
}

afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

describe('local correction work orders', () => {
  it('retains confirmed groups and counts while excluding free diagnostics, payloads, secrets and annotated IDs', () => {
    const packet = build();
    expect(packet.orders[0].findings.map(finding => finding.identity)).toEqual([first, second]);
    expect(packet.orders[0].occurrences).toBe(7);
    expect(packet.orders[0].affectedResourceBounds).toEqual({ lowerBound: 3, upperBound: 5, exact: false });
    expect(packet.orders[0].documentCount).toBeNull();
    expect(packet.orders[0].findings[0].paths).toEqual(['Bundle.entry[2].resource.name']);
    expect(packet.orders[0].findings[0].suggestions.length).toBeGreaterThan(0);
    expect(packet.orders[0].findings[0].suggestions[0]).not.toHaveProperty('patch');
    expect(packet.coverage.runComplete).toBeNull();
    expect(packet.basis.missing).toContain('content-pinned-ig-packages');
    expect(JSON.stringify(packet)).not.toMatch(/PRIVATE_|private-person-id|sampleDetails|sampleMessage/);
  });

  it('keeps incomplete coverage and absent identities explicit without inferring a cause from a matching message', () => {
    const packet = build({ ...grouped, groups: grouped.groups.slice(0, 1), summary: { totalGroups: 2, exportedGroups: 1, exportComplete: false, truncated: true } });
    expect(packet.coverage).toMatchObject({ exportComplete: false, missingGroups: 1 });
    expect(packet.orders[0].missingFindings).toEqual([second]);
    expect(packet.orders[0].findings).toHaveLength(1);
    expect(packet.orders[0].kind).toBe('rule-diagnosis');
  });

  it.each(['wrong-run', 'duplicate-group', 'false-complete', 'bad-count'] as const)('rejects %s evidence', defect => {
    const source = structuredClone(grouped);
    if (defect === 'wrong-run') source.filters.runId = 99;
    if (defect === 'duplicate-group') source.groups[1].signature = first.signature;
    if (defect === 'false-complete') source.summary.totalGroups = 3;
    if (defect === 'bad-count') source.groups[0].affectedResources = 50;
    expect(() => build(source)).toThrow();
  });

  it('cannot attach an evidence report for another run', () => {
    expect(() => build(grouped, { evidence: artifact({ runDetails: { runId: 99 } }) })).toThrow(/different runs/);
  });

  it('preserves pinned run metadata but does not promote malformed hashes or provisional locks', () => {
    const contract = { validation_fhir_version: '4.0.1', validator_version: '0.6.35', validation_ruleset_version: '2026.09.22.3',
      settings_hash: 'a'.repeat(16), validation_ruleset_hash: 'b'.repeat(64), validation_lock_hash: `sha256:${'c'.repeat(64)}`,
      validation_lock_status: 'locked', snapshot_schema_version: 2, terminology_source: 'Frozen terminology metadata', terminology_version: '2026.09',
      ig_packages: [{ packageId: 'hl7.fhir.eu.hdr', version: '0.1.0-ballot', checksumSha256: 'd'.repeat(64) }] };
    const evidence = { runDetails: { runId: 10 }, reproducibilityContract: contract };
    const packet = build(grouped, { evidence: artifact(evidence) });
    expect(packet.basis.missing).toEqual([]);
    expect(packet.basis.lockStatus).toBe('locked');
    expect(packet.basis.igPackages).toEqual(contract.ig_packages);
    const incomplete = build(grouped, { evidence: artifact({ ...evidence, reproducibilityContract: { ...contract,
      validation_lock_status: 'provisional', snapshot_schema_version: 0,
      ig_packages: [{ ...contract.ig_packages[0], checksumSha256: 'not-a-digest' }],
      validation_lock_missing_inputs: ['terminology'], validation_lock_immutability_warnings: ['mutable-source'],
      ig_packages_note: 'Legacy fallback: current settings when the report was generated.' } }) });
    expect(incomplete.basis.missing).toEqual(expect.arrayContaining([
      'content-pinned-ig-packages', 'frozen-run-snapshot', 'locked-validation-basis', 'validation-lock-inputs',
      'immutable-validation-inputs', 'historical-fallback-fields',
    ]));
    expect(incomplete.basis.igPackages[0].checksumSha256).toBeNull();
  });

  it('counts an identity once in packet coverage while retaining its assignment to multiple issues', () => {
    const sharedManifest = { schemaVersion: 1, issues: [manifest.issues[0], { ...manifest.issues[0], url: url.replace('/127', '/128') }] };
    const packet = build(grouped, { manifest: artifact(sharedManifest) });
    expect(packet.coverage.selectedGroups).toBe(2);
    expect(packet.orders.map(order => order.findings.length)).toEqual([2, 2]);
  });

  it('deduplicates observed row resource identities and retains suppressions, missing locations and missing basis', () => {
    const rows = {
      meta: { runId: 10, partialRun: false, mode: 'raw' }, summary: { totalIssues: 2, exportComplete: true, truncated: false },
      issues: [first, second].map(findingIdentity => ({ findingIdentity, resourceType: 'Bundle', fhirId: 'PRIVATE_PATIENT_NAME',
        code: 'structural-cardinality-min', canonicalPath: "Bundle.name.where(given='PRIVATE_PATIENT_NAME')", raw: { severity: 'error' },
        effective: { severity: 'warning', disposition: 'suppressed', text: 'PRIVATE_API_SECRET' }, assessment: { state: 'unverified' } })),
    };
    const packet = build(rows);
    expect(packet.orders[0].affectedResourceBounds).toEqual({ lowerBound: 1, upperBound: 1, exact: true });
    expect(packet.orders[0].findings[0]).toMatchObject({ paths: [], dispositions: ['suppressed'], rawSeverities: ['error'], assessments: ['unverified'], locationIncomplete: true });
    expect(packet.orders[0].findings[0].sampleResourceRefs[0]).toMatch(/^Bundle\/redacted:[a-f0-9]{16}$/);
    expect(JSON.stringify(packet)).not.toContain('PRIVATE_');
  });

  it('keeps dated contradictory issue history and unconfirmed source candidates as data in both formats', () => {
    const context = { schemaVersion: 1, issues: [{ url, kind: 'generator-correction',
      sourceHints: [{ file: 'php/getters/inpatientencounters.php', origin: 'issue', confidence: 'candidate' },
        { file: 'getters/inpatientencounters.php', origin: 'public-source', confidence: 'candidate', sha256: 'a'.repeat(64) }],
      history: [{ url: 'https://github.com/example/synthetic/issues/102#issuecomment-1', observedAt: '2026-09-13', statement: 'Conflicting historical claim. ``` Keep this quoted.' }],
      acceptanceCriteria: ['Repeat the confirmed scenarios with the same validation basis.'] }] };
    const packet = build(grouped, { context: artifact(context) });
    const markdown = renderCorrectionWorkOrdersMarkdown(packet);
    const encoded = markdown.match(/(`{3,})json\n([\s\S]+)\n\1\n$/)?.[2];
    expect(encoded).toBeDefined();
    expect(JSON.parse(encoded!)).toEqual(packet);
    expect(packet.orders[0].sourceHints[0].confidence).toBe('candidate');
    expect(packet.orders[0].sourceHints[1]).toEqual(context.issues[0].sourceHints[1]);
    expect(packet.orders[0].history).toEqual(context.issues[0].history);
  });

  it('rejects fabricated source confirmation and traversal paths', () => {
    for (const hint of [{ file: '../secret', origin: 'issue' }, { file: 'php/getter.php', origin: 'issue', confidence: 'confirmed' }]) {
      expect(() => build(grouped, { context: artifact({ schemaVersion: 1, issues: [{ url, kind: 'generator-correction', sourceHints: [hint] }] }) })).toThrow();
    }
  });

  it('writes both CLI artefacts locally with no key and a warning for the missing legacy basis', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'records-correction-test-'));
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network call'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest));
      writeFileSync(join(directory, 'findings.json'), JSON.stringify(grouped));
      const args = ['node', 'records', '--json', 'export-corrections', '--manifest', join(directory, 'manifest.json'), '--findings', join(directory, 'findings.json'), '--output', join(directory, 'orders')];
      await createProgram().parseAsync(args);
      expect(process.exitCode).toBe(2);
      const json = JSON.parse(readFileSync(join(directory, 'orders.json'), 'utf8'));
      expect(readFileSync(join(directory, 'orders.md'), 'utf8')).toContain(JSON.stringify(json, null, 2));
      expect(fetch).not.toHaveBeenCalled();
      const before = readFileSync(join(directory, 'orders.json'), 'utf8');
      await createProgram().parseAsync(args);
      expect(process.exitCode).toBe(3);
      expect(readFileSync(join(directory, 'orders.json'), 'utf8')).toBe(before);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

it.skipIf(!process.env.SYNDERAI_RUN_2451_EXPORT)('composes the actual legacy #127/#137 work orders through the CLI', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'records-synderai-orders-'));
  const source = process.env.SYNDERAI_RUN_2451_EXPORT!;
  const assetPath = (name: string) => fileURLToPath(new URL(`../../docs/internal/planning/assets/${name}`, import.meta.url));
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network call'));
  try {
    await createProgram().parseAsync(['node', 'records', '--json', 'export-corrections',
      '--manifest', assetPath('synderai-run-2451-issue-manifest.json'),
      '--context', assetPath('synderai-run-2451-correction-context.json'),
      '--evidence', assetPath('synderai-run-2451-recovered-metadata-2026-10-09.json'),
      '--findings', source, '--output', join(directory, 'orders')]);
    const packet = JSON.parse(readFileSync(join(directory, 'orders.json'), 'utf8')) as CorrectionWorkOrderPacket;
    expect(packet.coverage).toMatchObject({ selectedGroups: 339, missingGroups: 0, exportComplete: true, runComplete: null });
    expect(packet.orders.map(order => [order.findings.length, order.occurrences])).toEqual([[338, 1008], [1, 586]]);
    const hints = packet.orders[0].findings.flatMap(finding => finding.embeddedResourceHints);
    expect(hints).toHaveLength(338);
    expect(new Set(hints.map(hint => hint.resourceIdentitySha256)).size).toBe(336);
    expect(hints.every(hint => hint.resourceType === 'Encounter' && hint.confidence === 'candidate')).toBe(true);
    expect(packet.orders[0].findings.every(finding => !finding.embeddedResourceHintsAreMembershipProof
      && finding.annotationCoverage.join() === 'complete-syntactic' && finding.unparsedResourceAnnotations === 0)).toBe(true);
    expect(packet.orders[1].findings[0]).toMatchObject({ embeddedResourceHints: [], annotationCoverage: ['none'] });
    expect(packet.orders.every(order => order.documentCount === null)).toBe(true);
    expect(packet.orders[0].affectedResourceBounds).toEqual({ lowerBound: 336, upperBound: 1008, exact: false });
    const serialized = JSON.stringify(packet);
    expect(serialized).not.toMatch(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/);
    expect(readFileSync(join(directory, 'orders.md'), 'utf8')).toContain(JSON.stringify(packet, null, 2));
    expect(process.exitCode).toBe(2);
    expect(fetch).not.toHaveBeenCalled();
    if (process.env.SYNDERAI_CORRECTION_PACKET_OUTPUT) {
      writeFileSync(process.env.SYNDERAI_CORRECTION_PACKET_OUTPUT + '.json', readFileSync(join(directory, 'orders.json')));
      writeFileSync(process.env.SYNDERAI_CORRECTION_PACKET_OUTPUT + '.md', readFileSync(join(directory, 'orders.md')));
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
});
describe("finding-review", () => {
function inputs() {
  const findings = artifact(structuredClone(findingsExport));
  const evidence = artifact({ runDetails: { runId: 10 } });
  const proof = artifact({ schemaVersion: 1, sourceRunId: 10, positiveControls: 1, negativeControls: 1 });
  const decisions = { schemaVersion: 1, sourceRunId: 10, findingsSha256: findings.sha256, evidenceSha256: evidence.sha256,
    assessments: findings.value.groups.map(group => ({ identity: structuredClone(group.findingIdentity), family: group.code,
      status: 'unverified', reason: 'basis-incomplete', occurrences: group.occurrences, proofSha256s: [] as string[] })) };
  return { findings, evidence, decisions, proofs: [proof] };
}
function prepare(value = inputs()) {
  return prepareFindingReview({ ...value, decisions: artifact(value.decisions) });
}

describe('evidence-bound finding review', () => {
  it('accounts for every identity and retains native findings without importing diagnostics', () => {
    const review = prepare();
    expect(review.coverage).toMatchObject({ nativeIdentities: 3, reviewedIdentities: 3, recordedOccurrences: 9,
      allExportedIdentitiesClassified: true, clinicalPopulationComplete: false, allActualDefectsDetected: false });
    expect(review.assessments.find(row => row.identity.signature === firstIdentity.signature)?.native).toMatchObject({ severity: 'error', rawSeverity: 'warning', occurrences: 4 });
    expect(JSON.stringify(review)).not.toMatch(/PRIVATE_|private-id|sampleMessage|sampleDetails/);
    expect(review.basis.missing).toContain('terminologyVersion');
    expect(renderFindingReviewMarkdown(review)).toContain('Mail ungesendet');
  });
  it('keeps DQA cohort membership separate from occurrence counts', () => {
    const value = inputs(); value.findings.value.groups[2].affectedResources = 4439;
    value.findings = artifact(value.findings.value); value.decisions.findingsSha256 = value.findings.sha256;
    expect(prepare(value).assessments.find(row => row.identity.kind === 'data-quality')?.native).toMatchObject({
      occurrences: 2, reportedAffectedResources: 4439,
    });
  });
  it('requires supplied proof hashes for a confirmed assessment', () => {
    const value = inputs(); value.decisions.assessments[0].status = 'confirmed-violation';
    expect(() => prepare(value)).toThrow('hash-bound evidence');
    value.decisions.assessments[0].proofSha256s = [value.proofs[0].sha256];
    expect(prepare(value).assessments.find(row => row.identity.signature === firstIdentity.signature)?.status).toBe('confirmed-violation');
  });
  it.each(['wrong-run', 'wrong-findings', 'wrong-evidence', 'missing', 'duplicate', 'unknown', 'counts', 'unknown-proof', 'clinical-text'] as const)('rejects %s', defect => {
    const value = inputs();
    if (defect === 'wrong-run') value.decisions.sourceRunId++;
    if (defect === 'wrong-findings') value.decisions.findingsSha256 = 'c'.repeat(64);
    if (defect === 'wrong-evidence') value.decisions.evidenceSha256 = 'd'.repeat(64);
    if (defect === 'missing') value.decisions.assessments.pop();
    if (defect === 'duplicate') value.decisions.assessments[1] = value.decisions.assessments[0];
    if (defect === 'unknown') value.decisions.assessments[0].identity.signature = `logical:${'e'.repeat(32)}`;
    if (defect === 'counts') value.decisions.assessments[0].occurrences++;
    if (defect === 'unknown-proof') value.decisions.assessments[0].proofSha256s = ['e'.repeat(64)];
    if (defect === 'clinical-text') Object.assign(value.decisions.assessments[0], { diagnostics: 'PRIVATE_PATIENT_NAME' });
    expect(() => prepare(value)).toThrow();
  });
  it.each([['completed', true], ['stopped', false], ['unknown', null]] as const)('uses explicit %s lifecycle from the bound evidence', (lifecycle, expected) => {
    const value = inputs();
    value.evidence = artifact({ ...value.evidence.value, runDetails: { runId: 10, lifecycle } });
    value.decisions.evidenceSha256 = value.evidence.sha256;
    expect(prepare(value).coverage.runComplete).toBe(expected);
  });
  it.each([
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: 'fail' }, true],
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: 'pass' }, true],
    [{ runId: 10, lifecycleStatus: 'completed' }, true],
    [{ runId: 10, lifecycle_status: 'completed' }, true],
    [{ runId: 10, lifecycleStatus: 'stopped', completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: 'fail' }, false],
    [{ runId: 10, passFailStatus: 'running' }, false],
    [{ runId: 10, completedAt: '2026-11-28T10:00:00.000Z', passFailStatus: null }, null],
  ] as const)('derives runComplete from Records evidence runDetails %j', (runDetails, expected) => {
    const value = inputs();
    value.evidence = artifact({ runDetails });
    value.decisions.evidenceSha256 = value.evidence.sha256;
    expect(prepare(value).coverage.runComplete).toBe(expected);
  });
  it('does not mutate native findings or elevate export completeness into clinical approval', () => {
    const value = inputs(), original = structuredClone(value.findings.value);
    const review = prepare(value);
    expect(value.findings.value).toEqual(original);
    expect(review.approvedForSending).toBe(false);
    expect(review.mailSent).toBe(false);
  });
});
});
describe("github-finding-manifest", () => {
const identities = (count: number) => Array.from({ length: count }, (_, index) => ({
  kind: 'logical', signature: `logical:${index.toString(16).padStart(32, '0')}`,
}));
const issue = (count = 1, number = 127) => ({
  url: `https://github.com/example/synthetic/issues/${number}`, sourceRunId: 10, findings: identities(count),
});
const manifest = () => ({ schemaVersion: 1, issues: [issue()] });

describe('CLI-local GitHub finding collections', () => {
  it('retains every identity of one large issue without changing the issue boundary', () => {
    const input = { schemaVersion: 1, issues: [issue(338)] };
    expect(parseGitHubFindingManifest(input)).toEqual(input);
  });

  it('accepts 2000 identities per issue but rejects 2001', () => {
    expect(parseGitHubFindingManifest({ schemaVersion: 1, issues: [issue(2000)] }).issues[0].findings).toHaveLength(2000);
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [issue(2001)] })).toThrow();
  });

  it('bounds distinct issues and total references independently', () => {
    const input = { schemaVersion: 1, issues: Array.from({ length: 200 }, (_, index) => issue(1, index + 1)) };
    expect(parseGitHubFindingManifest(input).issues).toHaveLength(200);
    expect(() => parseGitHubFindingManifest({ ...input, issues: [...input.issues, issue(1, 201)] })).toThrow();
    const maximum = { schemaVersion: 1, issues: Array.from({ length: 5 }, (_, index) => issue(2000, index + 1)) };
    expect(parseGitHubFindingManifest(maximum).issues.flatMap(entry => entry.findings)).toHaveLength(10000);
    expect(() => parseGitHubFindingManifest({ ...maximum, issues: [...maximum.issues, issue(1, 6)] })).toThrow();
  });

  it('rejects duplicate identities across prospective API batches while allowing reuse by another issue', () => {
    const entry = issue(51);
    entry.findings[50] = entry.findings[0];
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [entry] })).toThrow();
    expect(parseGitHubFindingManifest({ schemaVersion: 1, issues: [issue(1, 127), issue(1, 128)] }).issues).toHaveLength(2);
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [issue(), issue()] })).toThrow();
  });

  it.each([0, -1, 1.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '10', null])('rejects source run %s', sourceRunId => {
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [{ ...issue(), sourceRunId }] })).toThrow();
  });

  it.each([
    null, [], {}, { ...manifest(), organizationId: 7 }, { ...manifest(), schemaVersion: 2 },
    { ...manifest(), issues: [] }, { ...manifest(), issues: [{ ...issue(), findings: [] }] },
    { ...manifest(), issues: [{ ...issue(), authToken: 'PRIVATE_SECRET' }] },
    { ...manifest(), issues: [{ ...issue(), findings: [{ ...identities(1)[0], payload: 'PRIVATE_SECRET' }] }] },
    { ...manifest(), issues: [{ ...issue(), findings: [{ kind: 'logical', signature: 'unknown' }] }] },
  ])('rejects undeclared scopes, malformed identities and incomplete collections (%#)', input => {
    expect(() => parseGitHubFindingManifest(input)).toThrow('Invalid GitHub finding manifest');
  });

  it.each([
    'http://github.com/example/synthetic/issues/127', 'https://user:PRIVATE_SECRET@example.test/project/repo/issues/127',
    'https://github.com/example/synthetic/issues/127?token=PRIVATE_SECRET', 'https://github.com/example/synthetic/issues/127#comment',
    'https://github.com/example/synthetic/pull/127', 'invalid',
    'https://github.example.test/org/repo/issues/137', 'https://evil-github.com/org/repo/issues/1',
    'https://github.com.evil.test/org/repo/issues/1', 'https://github.com:8443/org/repo/issues/1',
  ])('rejects unsafe, non-github.com, or non-issue URLs (%s)', url => {
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [{ ...issue(), url }] })).toThrow();
  });

  it('accepts strict DQA identities and case-insensitive github.com hostnames', () => {
    const input = { schemaVersion: 1, issues: [{ ...issue(), url: 'https://GITHUB.COM/hl7-eu/SYNDERAI/issues/157',
      findings: [{ kind: 'data-quality', signature: 'dqa:ehds-lab-readiness@2.0.1:eu-lab-bundle-profile' }] }] };
    expect(parseGitHubFindingManifest(input)).toEqual(input);
  });

  it('rejects sparse collections and isolates a parsed manifest from later caller mutations', () => {
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: new Array(1) })).toThrow();
    expect(() => parseGitHubFindingManifest({ schemaVersion: 1, issues: [{ ...issue(), findings: new Array(1) }] })).toThrow();
    const input = manifest(), parsed = parseGitHubFindingManifest(input);
    input.issues[0].findings[0].signature = `logical:${'f'.repeat(32)}`;
    expect(parsed.issues[0].findings[0].signature).not.toBe(input.issues[0].findings[0].signature);
  });
});
});
describe("verify-findings", () => {
const first = { kind: 'logical' as const, signature: `logical:${'a'.repeat(32)}` };
const second = { kind: 'data-quality' as const, signature: 'dqa:records.core@1.0.0:missing-code' };
const manifest = { schemaVersion: 1 as const, issues: [{ url: 'https://github.com/example/synthetic/issues/15', sourceRunId: 10, findings: [first, second] }] };

function response(statuses: FindingVerificationStatus[]) {
  return { verification: { sourceRunId: 10, verificationRunId: 11, validatorChanged: false,
    findings: [first, second].map((identity, index) => ({ identity, status: statuses[index], reason: 'proof',
      sourceOccurrences: 2, remainingOccurrences: statuses[index] === 'persists' ? 1 : 0, qualityRulePassed: null })) } };
}

describe('GitHub finding verification', () => {
  it.each([
    [['resolved', 'resolved'], 'resolved', 0],
    [['resolved', 'persists'], 'persists', 1],
    [['resolved', 'inconclusive'], 'inconclusive', 3],
    [['resolved', 'not_comparable'], 'not_comparable', 3],
    [['persists', 'inconclusive'], 'persists', 3],
  ] as const)('requires every linked group to resolve: %j', async (statuses, status, exitCode) => {
    const client = { post: vi.fn(async () => response([...statuses])) };
    const result = await verifyGitHubFindings(client as never, manifest, 11);
    expect(result.issues[0].status).toBe(status);
    expect(result.exitCode).toBe(exitCode);
    expect(result.success).toBe(exitCode === 0);
    expect(client.post).toHaveBeenCalledExactlyOnceWith('/api/validation/runs/verify-findings', {
      sourceRunId: 10, verificationRunId: 11, findings: [first, second],
    });
  });

  it.each(['missing', 'wrong-run', 'duplicate', 'wrong-identity'])('rejects %s evidence instead of reporting resolved', async kind => {
    const result = response(['resolved', 'resolved']);
    if (kind === 'missing') result.verification.findings.pop();
    if (kind === 'wrong-run') result.verification.verificationRunId = 99;
    if (kind === 'duplicate') result.verification.findings[1] = result.verification.findings[0];
    if (kind === 'wrong-identity') result.verification.findings[0].identity = { ...first, signature: `logical:${'b'.repeat(32)}` };
    await expect(verifyGitHubFindings({ post: vi.fn(async () => result) } as never, manifest, 11)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
  });

  it('rejects invented tenant scopes, duplicate issues and invalid identities', () => {
    expect(() => parseGitHubFindingManifest({ ...manifest, organizationId: 7 })).toThrow();
    expect(() => parseGitHubFindingManifest({ ...manifest, issues: [manifest.issues[0], manifest.issues[0]] })).toThrow();
    expect(() => parseGitHubFindingManifest({ ...manifest, issues: [{ ...manifest.issues[0], findings: [{ kind: 'logical', signature: 'unknown' }] }] })).toThrow();
  });

  it.each(['resolved', 'persists', 'inconclusive'] as const)('verifies every group of a 338-finding issue, including a final %s', async lastStatus => {
    const findings: FindingIdentity[] = Array.from({ length: 338 }, (_, index) => ({
      kind: 'logical', signature: `logical:${index.toString(16).padStart(32, '0')}`,
    }));
    const largeManifest = { ...manifest, issues: [{ ...manifest.issues[0], findings }] };
    const post = vi.fn(async (_path: string, input: { sourceRunId: number; verificationRunId: number; findings: FindingIdentity[] }) => ({
      verification: {
        sourceRunId: input.sourceRunId, verificationRunId: input.verificationRunId, validatorChanged: false,
        findings: input.findings.map(identity => ({
          identity, status: identity.signature === findings.at(-1)?.signature ? lastStatus : 'resolved',
          reason: 'synthetic evidence', sourceOccurrences: 1,
          remainingOccurrences: identity.signature === findings.at(-1)?.signature && lastStatus !== 'resolved' ? 1 : 0,
          qualityRulePassed: null,
        })),
      },
    }));
    const result = await verifyGitHubFindings({ post } as never, largeManifest, 11);
    expect(post.mock.calls.map(([, input]) => input.findings.length)).toEqual([50, 50, 50, 50, 50, 50, 38]);
    expect(post.mock.calls.every(([, input]) => verifyFindingsRequestSchema.safeParse(input).success)).toBe(true);
    expect(result.issues[0].verification.findings).toHaveLength(338);
    expect(new Set(result.issues[0].verification.findings.map(finding => finding.identity.signature)).size).toBe(338);
    expect(result.issues[0].batches).toHaveLength(7);
    expect(result.issues[0].status).toBe(lastStatus);
    expect(result.success).toBe(lastStatus === 'resolved');
    expect(result.exitCode).toBe(lastStatus === 'resolved' ? 0 : lastStatus === 'persists' ? 1 : 3);
  });

  it.each(['missing-tail', 'changed-basis'] as const)('rejects a %s in a later batch', async defect => {
    const findings: FindingIdentity[] = Array.from({ length: 51 }, (_, index) => ({
      kind: 'logical', signature: `logical:${index.toString(16).padStart(32, '0')}`,
    }));
    const post = vi.fn(async (_path: string, input: { findings: FindingIdentity[] }) => ({
      verification: {
        sourceRunId: 10, verificationRunId: 11,
        validatorChanged: defect === 'changed-basis' && input.findings.length === 1,
        findings: (defect === 'missing-tail' && input.findings.length === 1 ? [] : input.findings).map(identity => ({
          identity, status: 'resolved', reason: 'synthetic evidence', sourceOccurrences: 1, remainingOccurrences: 0, qualityRulePassed: null,
        })),
      },
    }));
    await expect(verifyGitHubFindings({ post } as never, {
      ...manifest, issues: [{ ...manifest.issues[0], findings }],
    }, 11)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
  });

  it('keeps the 50-finding API limit and bounded duplicate-free manifests', () => {
    const findings: FindingIdentity[] = Array.from({ length: 2001 }, (_, index) => ({
      kind: 'logical', signature: `logical:${index.toString(16).padStart(32, '0')}`,
    }));
    const withFindings = (selected: FindingIdentity[]) => ({ ...manifest, issues: [{ ...manifest.issues[0], findings: selected }] });
    expect(parseGitHubFindingManifest(withFindings(findings.slice(0, 338)))).toBeDefined();
    expect(() => parseGitHubFindingManifest(withFindings(findings))).toThrow();
    expect(() => parseGitHubFindingManifest(withFindings([...findings.slice(0, 50), findings[0]]))).toThrow();
    expect(verifyFindingsRequestSchema.safeParse({ sourceRunId: 10, verificationRunId: 11, findings: findings.slice(0, 51) }).success).toBe(false);
  });
});

describe('verify-findings CLI --output safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    process.exitCode = 0;
  });

  it('writes verification output atomically with 0600 permissions and rejects symlink targets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'records-verify-out-'));
    vi.stubEnv('RECORDS_AUTH_TOKEN', 'records_test_key');
    vi.stubEnv('RECORDS_API_URL', 'https://records.invalid/api');
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(response(['resolved', 'resolved']))));
    try {
      const manifestPath = join(dir, 'manifest.json');
      writeFileSync(manifestPath, JSON.stringify(manifest));

      const outPath = join(dir, 'nested', 'verification.json');
      await createProgram().parseAsync([
        'node', 'records', '--json', 'verify-findings', '--manifest', manifestPath, '--run-id', '11', '--output', outPath,
      ]);
      expect(process.exitCode).toBe(0);
      expect(statSync(outPath).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(outPath, 'utf8')).success).toBe(true);
      expect(readdirSync(join(dir, 'nested'))).toEqual(['verification.json']);

      const targetFile = join(dir, 'secret-target.json');
      writeFileSync(targetFile, '{"keep":true}');
      const symlinkPath = join(dir, 'symlink-out.json');
      symlinkSync(targetFile, symlinkPath);
      await createProgram().parseAsync([
        'node', 'records', '--json', 'verify-findings', '--manifest', manifestPath, '--run-id', '11', '--output', symlinkPath,
      ]);
      expect(process.exitCode).toBe(3);
      expect(readFileSync(targetFile, 'utf8')).toBe('{"keep":true}');

      const danglingTarget = join(dir, 'never-created.json');
      const danglingLink = join(dir, 'dangling-out.json');
      symlinkSync(danglingTarget, danglingLink);
      await createProgram().parseAsync([
        'node', 'records', '--json', 'verify-findings', '--manifest', manifestPath, '--run-id', '11', '--output', danglingLink,
      ]);
      expect(process.exitCode).toBe(3);
      expect(existsSync(danglingTarget)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
});
