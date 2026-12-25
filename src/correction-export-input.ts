import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import {
  findingIdentitySchema,
  type FindingIdentity,
} from '@records-fhir/validation-types/validation/finding-verification';
import { CLIError } from './errors.js';
import { inspectCorrectionLocation, type EmbeddedResourceLocationHint } from './correction-locations.js';

export interface CorrectionArtifact { value: unknown; sha256: string }
export interface CorrectionFinding {
  identity: FindingIdentity;
  code: string | null;
  aspect: string | null;
  path: string | null;
  embeddedResourceHints: EmbeddedResourceLocationHint[];
  annotationCoverage: ReturnType<typeof inspectCorrectionLocation>['annotationCoverage'];
  unparsedResourceAnnotations: number;
  profiles: string[];
  resourceType: string | null;
  occurrences: number;
  reportedAffectedResources: number | null;
  resourceRef: string | null;
  reportedSeverity: string | null;
  rawSeverity: string | null;
  disposition: string;
  assessment: string;
  validatorVersion: string | null;
  rulesetVersion: string | null;
}
export interface CorrectionFindingExport {
  runId: number;
  format: 'issue-groups' | 'run-rows';
  complete: boolean;
  runComplete: boolean | null;
  findings: CorrectionFinding[];
  unknownIdentities: number;
}

export function readCorrectionArtifact(path: string, limit = 67_108_864): CorrectionArtifact {
  let descriptor: number | undefined;
  try {
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > 67_108_864) throw new Error('Invalid size limit');
    const entry = lstatSync(path);
    if (!entry.isFile()) throw new Error('Expected regular file');
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(descriptor);
    if (!before.isFile() || before.size > limit || before.dev !== entry.dev || before.ino !== entry.ino) {
      throw new Error('Expected bounded regular file');
    }
    const buffer = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    const bytes = buffer.subarray(0, length);
    const after = fstatSync(descriptor);
    if (length !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      throw new Error('Input changed while reading');
    }
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return { value, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch {
    throw CLIError.invalidInput('Cannot read a correction input. Expected bounded regular UTF-8 JSON without symlinks.');
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

export function correctionRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function correctionToken(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+|/-]{0,511}$/.test(value) ? value : null;
}

export function correctionCanonical(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null;
  const [canonical, version] = value.split('|');
  if (version !== undefined && !correctionToken(version)) return null;
  try {
    const url = new URL(canonical);
    return ['http:', 'https:', 'urn:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
      ? value : null;
  } catch { return null; }
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function severity(value: unknown): string | null {
  return typeof value === 'string' && ['fatal', 'error', 'warning', 'information'].includes(value) ? value : null;
}

function safeResourceRef(row: Record<string, unknown>): string | null {
  if (typeof row.fhirId !== 'string' || !row.fhirId.trim() || !correctionToken(row.resourceType)) return null;
  const id = /^redacted:[a-f0-9]{16}$/.test(row.fhirId) ? row.fhirId
    : `redacted:${createHash('sha256').update(row.fhirId).digest('hex').slice(0, 16)}`;
  return `${row.resourceType}/${id}`;
}

function normalizeFinding(value: unknown, grouped: boolean): CorrectionFinding | null {
  const row = correctionRecord(value);
  const raw = correctionRecord(row.raw), effective = correctionRecord(row.effective);
  const identity = findingIdentitySchema.safeParse(row.findingIdentity ?? {
    kind: typeof row.signature === 'string' && row.signature.startsWith('dqa:') ? 'data-quality' : 'logical',
    signature: row.signature,
  });
  if (!identity.success) return null;
  const occurrences = grouped ? count(row.occurrences) : 1;
  if (occurrences === null || occurrences === 0) throw CLIError.invalidInput('Finding occurrence counts are invalid.');
  const affected = grouped ? count(row.affectedResources) : row.fhirId ? 1 : null;
  // A cohort DQA finding can identify several affected resources in one occurrence.
  if (identity.data.kind !== 'data-quality' && affected !== null && affected > occurrences) {
    throw CLIError.invalidInput('Affected-resource count exceeds occurrences.');
  }
  const profiles = Array.isArray(row.profiles) ? row.profiles : [row.profile];
  const location = inspectCorrectionLocation(row.canonicalPath);
  return {
    identity: identity.data, code: correctionToken(row.code ?? raw.code), aspect: correctionToken(row.aspect),
    ...location,
    profiles: profiles.map(correctionCanonical).filter((profile): profile is string => profile !== null),
    resourceType: correctionToken(row.resourceType), occurrences, reportedAffectedResources: affected,
    resourceRef: grouped ? null : safeResourceRef(row),
    reportedSeverity: severity(row.severity ?? effective.severity), rawSeverity: severity(raw.severity),
    disposition: ['active', 'published', 'suppressed', 'waived', 'accepted'].includes(String(effective.disposition))
      ? String(effective.disposition) : 'unknown',
    assessment: ['data-finding', 'unverified', 'execution-failure', 'not-performed'].includes(String(correctionRecord(row.assessment).state))
      ? String(correctionRecord(row.assessment).state) : 'unknown',
    validatorVersion: correctionToken(row.validatorPackageVersion), rulesetVersion: correctionToken(row.validationRulesetVersion),
  };
}

export function parseCorrectionFindingExport(value: unknown): CorrectionFindingExport {
  const payload = correctionRecord(value), meta = correctionRecord(payload.meta), summary = correctionRecord(payload.summary);
  const grouped = Array.isArray(payload.groups);
  const rows = grouped ? payload.groups : payload.issues;
  const runId = count(grouped ? correctionRecord(payload.filters).runId : meta.runId);
  if (!runId || !Array.isArray(rows) || typeof summary.exportComplete !== 'boolean'
    || summary.truncated !== !summary.exportComplete
    || count(grouped ? summary.exportedGroups : summary.totalIssues) !== rows.length) {
    throw CLIError.invalidInput('Findings input is not a run-scoped export with consistent coverage metadata.');
  }
  if (grouped && summary.exportComplete && count(summary.totalGroups) !== rows.length) {
    throw CLIError.invalidInput('The grouped export declares missing groups as complete.');
  }
  if (!grouped && typeof meta.partialRun !== 'boolean') throw CLIError.invalidInput('Run coverage is missing.');
  const findings = rows.map(row => normalizeFinding(row, grouped)).filter((row): row is CorrectionFinding => row !== null);
  if (grouped && new Set(findings.map(row => row.identity.signature)).size !== findings.length) {
    throw CLIError.invalidInput('Grouped finding identities must be unique.');
  }
  return {
    runId, format: grouped ? 'issue-groups' : 'run-rows', complete: summary.exportComplete,
    runComplete: grouped ? null : !meta.partialRun, findings, unknownIdentities: rows.length - findings.length,
  };
}

export interface CorrectionBasis {
  fhirVersion: string | null;
  validatorVersion: string | null;
  rulesetVersion: string | null;
  settingsHash: string | null;
  rulesetHash: string | null;
  lockHash: string | null;
  lockStatus: 'locked' | 'provisional' | null;
  igPackages: Array<{ packageId: string; version: string; checksumSha256: string | null }>;
  terminologySourceHash: string | null;
  terminologyVersion: string | null;
  missing: string[];
}

const INCOMPLETE_LIFECYCLE_STATES = new Set([
  'stopped', 'failed', 'interrupted', 'running', 'paused', 'cancelled', 'canceled', 'error', 'pending', 'queued',
]);
const COMPLETED_GATE_VERDICTS = new Set(['pass', 'warn', 'fail']);

export function resolveRunComplete(sourceRunComplete: boolean | null, evidenceValue: unknown): boolean | null {
  if (sourceRunComplete !== null) return sourceRunComplete;
  if (evidenceValue === undefined) return null;
  const runDetails = correctionRecord(correctionRecord(evidenceValue).runDetails);
  const rawLifecycle = runDetails.lifecycle ?? runDetails.lifecycleStatus ?? runDetails.lifecycle_status;
  if (typeof rawLifecycle === 'string' && rawLifecycle.trim()) {
    const lifecycle = rawLifecycle.trim().toLowerCase();
    if (lifecycle === 'completed') return true;
    if (INCOMPLETE_LIFECYCLE_STATES.has(lifecycle)) return false;
    return null;
  }
  const passFail = typeof runDetails.passFailStatus === 'string' ? runDetails.passFailStatus.trim().toLowerCase() : null;
  if (passFail && INCOMPLETE_LIFECYCLE_STATES.has(passFail)) return false;
  const completedAt = typeof runDetails.completedAt === 'string' && runDetails.completedAt.trim().length > 0
    && Number.isFinite(Date.parse(runDetails.completedAt));
  if (completedAt && passFail && COMPLETED_GATE_VERDICTS.has(passFail)) return true;
  return null;
}

export function parseCorrectionBasis(value: unknown, runId: number): CorrectionBasis {
  const evidence = correctionRecord(value), contract = correctionRecord(evidence.reproducibilityContract);
  if (value !== undefined && correctionRecord(evidence.runDetails).runId !== runId) {
    throw CLIError.invalidInput('Evidence report and findings refer to different runs.');
  }
  const packages = Array.isArray(contract.ig_packages) ? contract.ig_packages : [];
  const igPackages = packages.flatMap(item => {
    const pkg = correctionRecord(item), packageId = correctionToken(pkg.packageId), version = correctionToken(pkg.version);
    const checksumSha256 = typeof pkg.checksumSha256 === 'string' && /^[a-f0-9]{64}$/i.test(pkg.checksumSha256)
      ? pkg.checksumSha256.toLowerCase() : null;
    return packageId && version ? [{ packageId, version, checksumSha256 }] : [];
  });
  const basis: CorrectionBasis = {
    fhirVersion: correctionToken(contract.validation_fhir_version), validatorVersion: correctionToken(contract.validator_version),
    rulesetVersion: correctionToken(contract.validation_ruleset_version), settingsHash: correctionToken(contract.settings_hash),
    rulesetHash: correctionToken(contract.validation_ruleset_hash), lockHash: correctionToken(contract.validation_lock_hash),
    lockStatus: contract.validation_lock_status === 'locked' || contract.validation_lock_status === 'provisional'
      ? contract.validation_lock_status : null, igPackages,
    terminologySourceHash: typeof contract.terminology_source === 'string'
      ? createHash('sha256').update(contract.terminology_source).digest('hex') : null,
    terminologyVersion: correctionToken(contract.terminology_version), missing: [],
  };
  for (const field of ['fhirVersion', 'validatorVersion', 'rulesetVersion', 'settingsHash', 'rulesetHash', 'lockHash', 'terminologySourceHash', 'terminologyVersion'] as const) {
    if (!basis[field]) basis.missing.push(field);
  }
  if (!igPackages.length || igPackages.some(pkg => !pkg.checksumSha256) || igPackages.length !== packages.length) basis.missing.push('content-pinned-ig-packages');
  if (count(contract.snapshot_schema_version) === null || contract.snapshot_schema_version === 0) basis.missing.push('frozen-run-snapshot');
  if (basis.lockStatus !== 'locked') basis.missing.push('locked-validation-basis');
  if (Array.isArray(contract.validation_lock_missing_inputs) && contract.validation_lock_missing_inputs.length > 0) basis.missing.push('validation-lock-inputs');
  if (Array.isArray(contract.validation_lock_immutability_warnings) && contract.validation_lock_immutability_warnings.length > 0) basis.missing.push('immutable-validation-inputs');
  if (['ig_packages_note', 'terminology_source_note', 'validator_app_version_note', 'thresholds_note'].some(key =>
    typeof contract[key] === 'string' && /legacy|current.*settings|when.*generated/i.test(contract[key]))) basis.missing.push('historical-fallback-fields');
  return basis;
}
