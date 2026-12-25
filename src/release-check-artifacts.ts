import { downloadGroupedRunFindings } from './release-grouped-findings.js';
import type { RecordsClient } from './client.js';
import { CLIError } from './errors.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export function writeReleaseArtifact(path: string, buffer: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buffer);
}

export interface FindingsArtifact {
  output: string;
  bytes: number;
  mode: 'effective' | 'raw' | 'grouped';
  exportComplete: boolean;
  partialRun: boolean;
}

export async function preserveFailedReleaseArtifacts(
  client: Pick<RecordsClient, 'getBinary' | 'post'>,
  options: { evidenceOutput: string; evidenceFormat: 'json' | 'pdf' | 'csv'; findingsOutput?: string;
    findingsMode?: 'effective' | 'raw' | 'grouped'; serverId?: number; includeResourceIds?: boolean; diagnosticsOutput?: string },
  context: { runId: number | null; terminal: boolean; operationalFailure: boolean;
    lifecycleStatus: string | null; gateStatus: string | null; findings: FindingsArtifact | null; evidenceSaved: boolean },
  errorCode: string,
  write: (path: string, buffer: Buffer) => void,
): Promise<void> {
  const artifactErrors: string[] = [];
  let { findings, evidenceSaved } = context;
  if (context.runId && context.terminal && options.findingsOutput && !findings) {
    try {
      findings = await downloadRunFindings(client, context.runId, options.findingsOutput,
        options.findingsMode ?? 'effective', options.includeResourceIds === true, write,
        options.serverId ? { serverId: options.serverId, completed: context.lifecycleStatus === 'completed' } : undefined);
    } catch { artifactErrors.push('Findings export unavailable; inspect the saved response if present.'); }
  }
  if (context.runId && context.terminal && !context.operationalFailure && !evidenceSaved) {
    try {
      const report = await client.post<{ reportId?: string; downloadUrl?: string }>(`/api/validation/runs/${context.runId}/evidence-report`, {
        format: options.evidenceFormat, reportType: 'run', title: `Release check — run ${context.runId}`, redactIds: true,
      });
      if (!report.reportId) throw CLIError.serverError('Missing report ID');
      const download = await client.getBinary(report.downloadUrl ?? `/api/validation/runs/evidence-reports/${report.reportId}/download?format=${options.evidenceFormat}`);
      write(options.evidenceOutput, download.buffer);
      evidenceSaved = true;
    } catch { artifactErrors.push('Run evidence report unavailable.'); }
  }
  if (options.diagnosticsOutput) {
    try {
      write(options.diagnosticsOutput, Buffer.from(JSON.stringify({
        success: false, error: errorCode, runId: context.runId, lifecycleStatus: context.lifecycleStatus,
        gateStatus: context.gateStatus, findings, evidenceOutput: evidenceSaved ? options.evidenceOutput : null, artifactErrors,
      }, null, 2) + '\n'));
    } catch { throw CLIError.serverError('Release check failed and its diagnostics file could not be written.',
      `Original failure: ${errorCode}. Check output directory permissions.`); }
  }
}

export async function downloadRunFindings(
  client: Pick<RecordsClient, 'getBinary'>,
  runId: number,
  output: string,
  mode: FindingsArtifact['mode'],
  includeResourceIds: boolean,
  write: (path: string, buffer: Buffer) => void,
  scope?: { serverId: number; completed: boolean },
): Promise<FindingsArtifact> {
  if (mode === 'grouped') {
    if (!scope) throw CLIError.invalidInput('Grouped findings require the trusted run/server scope.');
    return downloadGroupedRunFindings(client, runId, output, includeResourceIds, write, scope);
  }
  const downloaded = await client.getBinary(`/api/validation/runs/${runId}/issues/export?mode=${mode}&compression=none&redactIds=${!includeResourceIds}&limit=1000000`);
  // Preserve even a partial export for diagnosis, but never treat it as complete evidence.
  write(output, downloaded.buffer);
  let payload: unknown;
  try { payload = JSON.parse(downloaded.buffer.toString('utf8')); }
  catch { throw CLIError.serverError('Records returned an invalid findings export. The response was saved for diagnosis.'); }
  if (!payload || typeof payload !== 'object' || !('meta' in payload) || !('summary' in payload)
    || !('issues' in payload) || !Array.isArray(payload.issues)) {
    throw CLIError.serverError('Records returned no findings export metadata.');
  }
  const { meta, summary } = payload;
  if (!meta || typeof meta !== 'object' || !('runId' in meta) || meta.runId !== runId
    || !('mode' in meta) || meta.mode !== mode
    || !('partialRun' in meta) || typeof meta.partialRun !== 'boolean'
    || !summary || typeof summary !== 'object' || !('exportComplete' in summary) || typeof summary.exportComplete !== 'boolean'
    || !('truncated' in summary) || summary.truncated !== !summary.exportComplete
    || !('totalIssues' in summary) || summary.totalIssues !== payload.issues.length) {
    throw CLIError.serverError('Findings export metadata does not match the requested run.');
  }
  return { output, bytes: downloaded.buffer.length, mode, exportComplete: summary.exportComplete, partialRun: meta.partialRun };
}
