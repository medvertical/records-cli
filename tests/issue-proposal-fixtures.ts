import { createHash } from 'node:crypto';
import { prepareIssueAnalysis } from '../src/issue-analysis.js';

export const firstIdentity = { kind: 'logical', signature: `logical:${'a'.repeat(32)}` };
export const secondIdentity = { kind: 'logical', signature: `logical:${'b'.repeat(32)}` };
export const thirdIdentity = { kind: 'data-quality', signature: 'dqa:ehds-lab-readiness@2.0.1:eu-lab-bundle-profile' };
export const assignedUrl = 'https://github.com/example/synthetic/issues/127';
export const candidateUrl = 'https://github.com/example/synthetic/issues/128';
export const findingsExport = {
  filters: { runId: 10, serverId: 409 },
  groups: [
    { findingIdentity: firstIdentity, code: 'structural-cardinality-min', canonicalPath: 'Bundle.entry[2].resource/*Encounter/private-id*/.status',
      occurrences: 4, affectedResources: 2, resourceType: 'Bundle', severity: 'error',
      raw: { severity: 'warning' }, effective: { disposition: 'published' }, assessment: { state: 'data-finding' },
      sampleMessage: 'PRIVATE_PATIENT_NAME', sampleDetails: { token: 'PRIVATE_API_SECRET', resource: { resourceType: 'Patient', name: 'PRIVATE_PATIENT_NAME' } },
      profiles: ['http://example.test/StructureDefinition/test', 'https://PRIVATE_API_SECRET@example.test/profile?token=PRIVATE_API_SECRET'] },
    { findingIdentity: secondIdentity, code: 'terminology-ucum', canonicalPath: 'Bundle.entry[3].resource.valueQuantity.code',
      occurrences: 3, affectedResources: 3, resourceType: 'Bundle', severity: 'error' },
    { findingIdentity: thirdIdentity, code: 'eu-lab-bundle-profile', canonicalPath: 'Bundle.meta.profile',
      occurrences: 2, affectedResources: 2, resourceType: 'Bundle', severity: 'warning' },
  ], summary: { totalGroups: 3, exportedGroups: 3, exportComplete: true, truncated: false },
};
export const manifest = { schemaVersion: 1, issues: [{ url: assignedUrl, sourceRunId: 10, findings: [firstIdentity] }] };
export const catalog = { schemaVersion: 1, issues: [{ url: candidateUrl, title: 'LAB unit code correction', state: 'closed',
  observedAt: '2026-10-09', sourceHints: [{ file: 'getters/labobservations.php', sha256: 'c'.repeat(64) }] }] };

export function artifact(value: unknown) {
  return { value, sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}
export function prepare() {
  return prepareIssueAnalysis({ findings: artifact(findingsExport), manifest: artifact(manifest), catalog: artifact(catalog) });
}
export function response(analysisDigest = prepare().analysisDigest) {
  return structuredClone({
    schemaVersion: 1, analysisDigest, generator: { provider: 'offline-fixture', model: 'manual', promptVersion: 'records-metadata-investigations-v3' },
    proposals: [
      { title: 'Check the generated status field', findings: [firstIdentity], causeHypothesis: 'The template may emit a value from another FHIR release.',
        candidateIssueUrls: [] as string[], acceptanceCriteria: ['Confirm the exact version and repeat every assigned scenario.'] },
      { title: 'Check generated unit codes', findings: [secondIdentity], causeHypothesis: null,
        candidateIssueUrls: [candidateUrl], acceptanceCriteria: ['Check all relevant value and reference range codes in generated JSON.'] },
    ], deferredFindings: [{ finding: thirdIdentity, reason: 'Confirm rule applicability before proposing a generator change.' }],
  });
}
