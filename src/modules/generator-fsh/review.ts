import type { ValidationIssue } from '@records-fhir/validation-types';
import { object, relativeFile, sha256, type FileReceipt } from './files.js';
import { findSynderaiTemplateHints, type SynderaiTemplateHintSummary } from './synderai-templates.js';

export interface SourceReference {
  entityKey: string; fileSha256: string; file?: string; startLine: number; endLine: number;
  precision: 'fsh-entity' | 'inline-assignment-bound';
}
export interface ProjectMember {
  key: string; occurrenceSha256: string; source?: SourceReference; path?: string; pathSha256: string;
  code: string; aspect: string; severity: string; profileSha256: string; messageSha256: string;
  verification: string; checkOutcome: string; effective: boolean;
  templateCandidates?: SynderaiTemplateHintSummary;
}
export function sourceIndex(input: unknown, files: readonly FileReceipt[], exposePaths: boolean) {
  if (!Array.isArray(input) || input.length > 10_000) throw new Error('Missing or oversized SUSHI source index');
  const result = new Map<string, SourceReference>();
  for (const value of input) {
    const row = object(value);
    const output = relativeFile(row.outputFile);
    if (output.includes('/') || !output.endsWith('.json') || result.has(output)) throw new Error('Ambiguous SUSHI output mapping');
    const file = `input/fsh/${relativeFile(row.fshFile)}`;
    const receipt = files.find(item => item.file === file);
    if (!receipt || typeof row.fshName !== 'string' || row.fshName.length > 256
      || !Number.isSafeInteger(row.startLine) || !Number.isSafeInteger(row.endLine)
      || Number(row.startLine) < 1 || Number(row.endLine) < Number(row.startLine)
      || (receipt.lines !== undefined && Number(row.endLine) > receipt.lines)) throw new Error('Invalid source-index range or file');
    result.set(output, { entityKey: sha256(`${file}\n${row.fshName}\n${String(row.fshType)}`),
      fileSha256: receipt.sha256, ...(exposePaths ? { file } : {}), startLine: Number(row.startLine), endLine: Number(row.endLine), precision: 'fsh-entity' });
  }
  return result;
}

export function normalizedProjectPath(value: string): string {
  return value.replace(/\/\*[A-Za-z]+\/[A-Za-z0-9.-]{1,64}\*\//g, '');
}

/** Supplemental source links require a literal AST assignment and matching actual compiled child identity. */
export function inlineSourceIndex(input: unknown, outputIndex: ReadonlyMap<string, SourceReference>, files: readonly FileReceipt[], exposePaths: boolean,
  resources: readonly { output: string; resource: Record<string, unknown> }[]) {
  if (!Array.isArray(input) || input.length > 10_000) throw new Error('Invalid inline source metadata');
  const rows = input.map(object);
  const names = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (typeof row.name !== 'string' || names.has(row.name)) throw new Error('Ambiguous FSH instance name');
    names.set(row.name, row);
  }
  const result = new Map<string, SourceReference>();
  for (const { output, resource } of resources) {
    const rootSource = outputIndex.get(output);
    const root = rows.find(row => sha256(`input/fsh/${relativeFile(row.file)}\n${String(row.name)}\nInstance`) === rootSource?.entityKey);
    if (!root || !Array.isArray(root.assignments)) continue;
    for (const assignment of root.assignments.map(object)) {
      if (typeof assignment.path !== 'string' || !/^entry\[\d+\]\.resource$/.test(assignment.path) || typeof assignment.name !== 'string') continue;
      const child = names.get(assignment.name);
      const entry = Array.isArray(resource.entry) ? resource.entry[Number(assignment.path.match(/\[(\d+)\]/)![1])] : undefined;
      if (!child || !entry || typeof entry !== 'object' || !('resource' in entry) || object(entry.resource).id !== child.id) continue;
      const key = `Inline-${sha256(`${output}\n${assignment.path}`)}.json`;
      const bound = sourceIndex([{ outputFile: key, fshName: child.name, fshType: 'Instance', fshFile: child.file,
        startLine: child.startLine, endLine: child.endLine }], files, exposePaths).get(key)!;
      result.set(`${output}\n${assignment.path}`, { ...bound, precision: 'inline-assignment-bound' });
    }
  }
  return result;
}

function sourceFor(resource: Record<string, unknown>, issue: ValidationIssue, root: SourceReference | undefined,
  index: ReadonlyMap<string, SourceReference>): SourceReference | undefined {
  // SUSHI maps entities, not individual FSH assignments. Never invent property/Twig line precision.
  const entryIndex = normalizedProjectPath(issue.path ?? '').match(/^(?:Bundle\.)?entry\[(\d+)\]\.resource(?:\.|$)/)?.[1];
  if (entryIndex !== undefined && Array.isArray(resource.entry)) {
    const entry = resource.entry[Number(entryIndex)];
    if (entry && typeof entry === 'object' && 'resource' in entry) {
      const nested = object(entry.resource);
      if (typeof nested.resourceType === 'string' && typeof nested.id === 'string') {
        return index.get(`${nested.resourceType}-${nested.id}.json`) ?? root;
      }
    }
  }
  return root;
}
function targetResourceMetadata(resource: Record<string, unknown>, normalizedPath: string): {
  resourceType?: string;
  profile?: string;
} {
  const entryIndex = normalizedPath.match(/^(?:Bundle\.)?entry\[(\d+)\]\.resource(?:\.|$)/)?.[1];
  let target: Record<string, unknown> = resource;
  if (entryIndex !== undefined && Array.isArray(resource.entry)) {
    const entry = resource.entry[Number(entryIndex)];
    if (entry && typeof entry === 'object' && 'resource' in entry && entry.resource && typeof entry.resource === 'object') {
      target = object(entry.resource);
    }
  }
  const resourceType = typeof target.resourceType === 'string' ? target.resourceType : undefined;
  const meta = target.meta && typeof target.meta === 'object' && !Array.isArray(target.meta)
    ? target.meta as { profile?: unknown }
    : undefined;
  const profile = Array.isArray(meta?.profile) && typeof meta.profile[0] === 'string' ? meta.profile[0] : undefined;
  return { resourceType, profile };
}

export function projectMember(issue: ValidationIssue, resource: Record<string, unknown>, output: string,
  index: ReadonlyMap<string, SourceReference>, effective: boolean, inline: ReadonlyMap<string, SourceReference> = new Map()): ProjectMember {
  const normalizedPath = normalizedProjectPath(issue.path ?? '');
  const entryPath = normalizedPath.match(/^(?:Bundle\.)?(entry\[\d+\]\.resource)(?:\.|$)/)?.[1];
  const source = (entryPath ? inline.get(`${output}\n${entryPath}`) : undefined) ?? sourceFor(resource, issue, index.get(output), index);
  const details = issue.details && typeof issue.details === 'object' ? issue.details : {};
  const provenance = details.provenance && typeof details.provenance === 'object' ? details.provenance as Record<string, unknown> : {};
  const rawVerification = provenance.verification ?? details.verification;
  const verification = ['verified', 'unverified', 'not-applicable', 'unknown'].includes(String(rawVerification)) ? String(rawVerification) : 'unknown';
  const checkOutcome = ['data-finding', 'unverified', 'execution-failure', 'not-performed', 'unknown'].includes(String(details.checkOutcome))
    ? String(details.checkOutcome) : details.validationComplete === false ? 'unverified' : 'unspecified';
  const code = typeof issue.code === 'string' && /^[A-Za-z0-9_.-]{1,160}$/.test(issue.code) ? issue.code : 'opaque-rule';
  const field = normalizedPath && /^[A-Za-z0-9_.[\]]{1,512}$/.test(normalizedPath) ? normalizedPath : undefined;
  const profileSha256 = sha256(issue.profile ?? '');
  const key = sha256(JSON.stringify({ entity: source?.entityKey ?? sha256(output),
    path: normalizedPath, code, aspect: issue.aspect, severity: issue.severity, verification, checkOutcome, profileSha256 }));
  const targetMeta = targetResourceMetadata(resource, normalizedPath);
  const templateCandidates = findSynderaiTemplateHints({
    profile: issue.profile ?? targetMeta.profile,
    resourceType: targetMeta.resourceType,
    path: normalizedPath,
    fshFile: source?.file,
  });
  return { key, occurrenceSha256: sha256(JSON.stringify(issue)), ...(source ? { source } : {}), ...(field ? { path: field } : {}),
    pathSha256: sha256(issue.path ?? ''), code, aspect: String(issue.aspect ?? 'unknown'), severity: issue.severity,
    profileSha256, messageSha256: sha256(issue.message), verification, checkOutcome, effective,
    ...(templateCandidates ? { templateCandidates } : {}) };
}
export function investigationGroups(members: readonly ProjectMember[]) {
  const groups = new Map<string, { key: string; code: string; aspect: string; members: Array<{ key: string; ordinal: number }>; raw: number; effective: number;
    source?: SourceReference; templateCandidates?: SynderaiTemplateHintSummary; rootCauseConfirmed: false; publication: 'human-review-required' }>();
  for (const [ordinal, member] of members.entries()) {
    const key = sha256(JSON.stringify({ code: member.code, aspect: member.aspect, profile: member.profileSha256,
      source: member.source?.entityKey ?? null, outcome: member.checkOutcome, verification: member.verification }));
    const existing = groups.get(key);
    const group = existing ?? { key, code: member.code, aspect: member.aspect, members: [], raw: 0, effective: 0,
      ...(member.source ? { source: member.source } : {}), rootCauseConfirmed: false, publication: 'human-review-required' };
    if (member.templateCandidates) {
      const mergedTemplates = [...new Set([...(group.templateCandidates?.templates ?? []), ...member.templateCandidates.templates])];
      const mergedGetters = [...new Set([...(group.templateCandidates?.getters ?? []), ...member.templateCandidates.getters])].sort();
      const mergedSections = [...new Set([...(group.templateCandidates?.sections ?? []), ...member.templateCandidates.sections])].sort();
      const mergedReasons = [...new Set([...(group.templateCandidates?.matchReasons ?? []), ...member.templateCandidates.matchReasons])];
      group.templateCandidates = {
        confidence: 'candidate',
        origin: 'public-source',
        rootCauseConfirmed: false,
        templates: mergedTemplates,
        getters: mergedGetters,
        sections: mergedSections,
        matchReasons: mergedReasons,
      };
    }
    group.members.push({ key: member.key, ordinal });
    if (member.effective) group.effective++; else group.raw++;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function reviewMarkdown(report: { stage: string; status: string; basisSha256: string; members: readonly ProjectMember[] }) {
  const groups = investigationGroups(report.members);
  return [`# FSH project review`, '', `Stage: ${report.stage}. Status: ${report.status}.`, '',
    `Basis SHA-256: ${report.basisSha256}`, '',
    '| Rule | Aspect | Raw | Effective | FSH entity | Candidate templates |', '| --- | --- | ---: | ---: | --- | --- |',
    ...groups.map(group => `| ${group.code} | ${group.aspect} | ${group.raw} | ${group.effective} | ${group.source
      ? `${group.source.file ?? group.source.fileSha256}:${group.source.startLine}–${group.source.endLine}` : 'unmapped'} | ${
      group.templateCandidates?.templates.length ? group.templateCandidates.templates.join(', ') : 'none'} |`), '',
    'Groups are mechanical investigation candidates. Every raw/effective occurrence remains counted; no root cause or clinical resolution is inferred.',
    'Source ranges identify FSH entities, not exact property assignments or generator template lines.',
    'Candidate templates and PHP getters are deterministic public-source hints only (rootCauseConfirmed: false).',
    'No clinical payloads, message text, external AI calls or issue publication are included.', ''].join('\n');
}
