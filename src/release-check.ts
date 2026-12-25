import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RecordsClient } from './client.js';
import { CLIError } from './errors.js';
import { ExitCode, type ExitCodeValue } from './types.js';
import { downloadRunFindings, preserveFailedReleaseArtifacts, writeReleaseArtifact, type FindingsArtifact } from './release-check-artifacts.js';

export type EvidenceFormat = 'json' | 'pdf' | 'csv';

export interface ReleaseCheckOptions {
  serverId: number;
  environment?: string;
  baselineId?: number;
  useBaseline: boolean;
  setBaseline: boolean;
  resourceTypes?: string[];
  searchFilters?: Record<string, string>;
  resourceTypeCounts?: Record<string, number>;
  resourceTypeCountsAuthoritative?: boolean;
  forceFullScan?: boolean;
  jobTimeoutMs: number;
  pollIntervalMs: number;
  evidenceFormat: EvidenceFormat;
  evidenceOutput: string;
  idempotencyKey?: string;
  findingsOutput?: string;
  findingsMode?: FindingsArtifact['mode'];
  includeResourceIds?: boolean;
  diagnosticsOutput?: string;
}

interface ValidationRun {
  id: number;
  serverId?: number;
  environment?: string | null;
  isBaseline?: boolean;
  passFailStatus?: string | null;
  completedAt?: string | null;
  stateData?: Record<string, unknown> | null;
  lifecycleStatus?: string | null;
  jobId?: string;
}

interface DeltaComparison {
  currentRun?: { id?: number };
  baselineRun?: { id?: number };
  summary?: Record<string, unknown>;
  regression?: {
    detected?: boolean;
    severity?: string;
    reasons?: string[];
  };
}

export interface ReleaseCheckResult {
  success: boolean;
  status: 'pass' | 'warn' | 'fail';
  exitCode: ExitCodeValue;
  run: ValidationRun;
  baseline: {
    requestedId: number | null;
    resolvedId: number | null;
    set: boolean;
  };
  gate: {
    status: string;
    thresholds: unknown;
  };
  delta: DeltaComparison | null;
  findings: FindingsArtifact | null;
  evidence: {
    reportId: string;
    reportType: 'run' | 'delta';
    format: EvidenceFormat;
    output: string;
    contentType: string;
    bytes: number;
  };
}

export interface ReleaseCheckDependencies {
  signal?: AbortSignal;
  onStarted?: (run: ValidationRun) => void;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  writeEvidence?: (path: string, buffer: Buffer) => void;
  onProgress?: (run: ValidationRun) => void;
}

const OPERATIONAL_FAILURE_STATES = new Set(['failed', 'error', 'stopped', 'cancelled', 'canceled']);

function lifecycleStatus(run: ValidationRun): string {
  const stateStatus = run.lifecycleStatus ?? run.stateData?.status;
  return typeof stateStatus === 'string' ? stateStatus.toLowerCase() : '';
}

function operationalFailureMessage(run: ValidationRun): string {
  const detail = run.stateData?.errorMessage ?? run.stateData?.error ?? run.stateData?.statusMessage;
  return `Validation run ${run.id} ended in operational state ${lifecycleStatus(run)}${
    typeof detail === 'string' && detail.trim() ? `: ${detail.trim()}` : ''
  }.`;
}

function isTerminal(run: ValidationRun): boolean {
  const lifecycle = lifecycleStatus(run);
  const gate = run.passFailStatus?.toLowerCase();
  if (OPERATIONAL_FAILURE_STATES.has(lifecycle)) return true;
  if (lifecycle && lifecycle !== 'completed') return false;
  return gate === 'pass'
    || gate === 'warn'
    || gate === 'fail'
    || gate === 'no-data';
}

function evaluateGate(run: ValidationRun, delta: DeltaComparison | null): {
  status: 'pass' | 'warn' | 'fail';
  exitCode: ExitCodeValue;
} {
  const lifecycle = lifecycleStatus(run);
  if (OPERATIONAL_FAILURE_STATES.has(lifecycle)) throw CLIError.serverError(operationalFailureMessage(run));

  if (delta?.regression?.detected) return { status: 'fail', exitCode: ExitCode.FAIL };

  const gate = run.passFailStatus?.toLowerCase();
  if (gate === 'pass') return { status: 'pass', exitCode: ExitCode.PASS };
  if (gate === 'warn') return { status: 'warn', exitCode: ExitCode.WARN };
  if (gate === 'fail') return { status: 'fail', exitCode: ExitCode.FAIL };
  throw CLIError.serverError(`Validation run ${run.id} completed without a final quality-gate decision.`);
}

async function resolveBaseline(
  client: Pick<RecordsClient, 'get'>,
  options: ReleaseCheckOptions,
): Promise<number | undefined> {
  if (options.baselineId) return options.baselineId;
  if (!options.useBaseline) return undefined;

  const response = await client.get<{ runs?: ValidationRun[] }>('/api/validation/runs', {
    serverId: options.serverId,
    environment: options.environment,
    baseline: true,
    limit: 1,
  });
  const baseline = response.runs?.find((run) => run.isBaseline);
  if (!baseline) {
    throw CLIError.invalidInput(
      `No active baseline exists for server ${options.serverId}${options.environment ? ` in ${options.environment}` : ''}.`,
      'Pass --baseline-id <id>, omit --use-baseline, or establish a baseline first.',
    );
  }
  return baseline.id;
}

interface ArtifactJournal {
  run?: ValidationRun;
  findings?: FindingsArtifact;
  evidenceSaved?: boolean;
}

function assertRunScope(run: ValidationRun, options: ReleaseCheckOptions, previous?: ValidationRun): void {
  const environment = previous?.environment !== undefined ? previous.environment : options.environment;
  if (!Number.isSafeInteger(run.id) || run.id < 1 || run.id > 2_147_483_647
    || (previous && run.id !== previous.id)
    || (run.serverId !== undefined && run.serverId !== options.serverId)
    || (previous?.serverId !== undefined && run.serverId !== previous.serverId)
    || (environment !== undefined && run.environment !== environment)) {
    throw CLIError.serverError('Records returned a validation run outside the requested run, server or environment.');
  }
}

export async function executeReleaseCheck(
  client: Pick<RecordsClient, 'get' | 'post' | 'getBinary'>,
  options: ReleaseCheckOptions,
  dependencies: ReleaseCheckDependencies = {},
): Promise<ReleaseCheckResult> {
  const paths = [options.evidenceOutput, options.findingsOutput, options.diagnosticsOutput]
    .filter((path): path is string => path !== undefined).map(path => resolve(path));
  if (new Set(paths).size !== paths.length) throw CLIError.invalidInput('Evidence, findings and diagnostics must use different output paths.');
  const journal: ArtifactJournal = {};
  const write = dependencies.writeEvidence ?? writeReleaseArtifact;
  try {
    return await runReleaseCheck(client, options, { ...dependencies, writeEvidence: write }, journal);
  } catch (error) {
    const run = journal.run;
    if (options.findingsOutput || options.diagnosticsOutput) {
      await preserveFailedReleaseArtifacts(client, options, {
        runId: run?.id ?? null,
        terminal: !!run && isTerminal(run),
        operationalFailure: !!run && OPERATIONAL_FAILURE_STATES.has(lifecycleStatus(run)),
        lifecycleStatus: run ? lifecycleStatus(run) : null,
        gateStatus: run?.passFailStatus ?? null,
        findings: journal.findings ?? null,
        evidenceSaved: journal.evidenceSaved === true,
      }, error instanceof CLIError ? error.code : 'UNKNOWN', write);
    }
    if (error instanceof CLIError && options.diagnosticsOutput) {
      throw new CLIError(error.code, error.message, `${error.suggestion} Diagnostics: ${options.diagnosticsOutput}`, error.exitCode);
    }
    throw error;
  }
}

async function runReleaseCheck(
  client: Pick<RecordsClient, 'get' | 'post' | 'getBinary'>,
  options: ReleaseCheckOptions,
  dependencies: ReleaseCheckDependencies,
  journal: ArtifactJournal,
): Promise<ReleaseCheckResult> {
  const writeEvidence = dependencies.writeEvidence ?? writeReleaseArtifact;
  const baselineId = await resolveBaseline(client, options);
  dependencies.signal?.throwIfAborted();

  const idempotencyKey = options.idempotencyKey ?? `records-release-${randomUUID()}`;
  const start = await client.post<{
    run?: ValidationRun;
    statusUrl?: string;
    pollIntervalMs?: number;
  }>('/api/validation/runs', {
    serverId: options.serverId,
    environment: options.environment,
    baselineId,
    resourceTypes: options.resourceTypes,
    searchFilters: options.searchFilters,
    resourceTypeCounts: options.resourceTypeCounts,
    resourceTypeCountsAuthoritative: options.resourceTypeCountsAuthoritative,
    forceFullScan: options.forceFullScan,
  }, { 'Idempotency-Key': idempotencyKey });
  if (!start.run) throw CLIError.serverError('Records did not return a validation run ID.');
  assertRunScope(start.run, options);
  journal.run = start.run;
  dependencies.onStarted?.(start.run);
  dependencies.signal?.throwIfAborted();

  const statusUrl = start.statusUrl ?? `/api/validation/runs/${start.run.id}`;
  const pollInterval = options.pollIntervalMs > 0
    ? options.pollIntervalMs
    : Math.max(250, start.pollIntervalMs ?? 5000);
  const run = await waitForTerminalRun(client, options, dependencies, journal, start.run, statusUrl, pollInterval);

  if (options.findingsOutput) {
    journal.findings = await downloadRunFindings(client, run.id, options.findingsOutput,
      options.findingsMode ?? 'effective', options.includeResourceIds === true, writeEvidence,
      { serverId: options.serverId, completed: lifecycleStatus(run) === 'completed' });
  }

  if (OPERATIONAL_FAILURE_STATES.has(lifecycleStatus(run))) {
    throw CLIError.serverError(operationalFailureMessage(run));
  }
  if (run.passFailStatus?.toLowerCase() === 'no-data') {
    throw CLIError.serverError(`Validation run ${run.id} completed without a conformance decision (no-data).`);
  }
  if (journal.findings && (!journal.findings.exportComplete || journal.findings.partialRun)) {
    throw CLIError.serverError('The findings export is partial or truncated. Release evidence is incomplete.');
  }

  const thresholdResponse = await client.get<{ thresholds?: unknown }>('/api/validation/runs/thresholds', {
    serverId: options.serverId,
    environment: run.environment ?? options.environment,
  });

  let delta: DeltaComparison | null = null;
  if (baselineId) {
    const comparison = await client.get<{ comparison?: DeltaComparison }>(
      `/api/validation/runs/${run.id}/compare/${baselineId}`,
    );
    if (!comparison.comparison) throw CLIError.serverError('Records returned no baseline comparison.');
    delta = comparison.comparison;
  }

  const gate = evaluateGate(run, delta);
  const reportType = baselineId ? 'delta' : 'run';
  const report = await client.post<{
    reportId?: string;
    downloadUrl?: string;
  }>(`/api/validation/runs/${run.id}/evidence-report`, {
    format: options.evidenceFormat,
    reportType,
    baselineId,
    title: `Release check — run ${run.id}`,
    redactIds: true,
  });
  if (!report.reportId) throw CLIError.serverError('Records did not return an evidence report ID.');
  const downloadUrl = report.downloadUrl
    ?? `/api/validation/runs/evidence-reports/${report.reportId}/download?format=${options.evidenceFormat}`;
  const downloaded = await client.getBinary(downloadUrl);
  writeEvidence(options.evidenceOutput, downloaded.buffer);
  journal.evidenceSaved = true;

  let baselineSet = false;
  if (options.setBaseline && gate.exitCode === ExitCode.PASS) {
    await client.post(`/api/validation/runs/${run.id}/baseline`);
    baselineSet = true;
  }

  return {
    success: gate.exitCode === ExitCode.PASS,
    status: gate.status,
    exitCode: gate.exitCode,
    run,
    baseline: {
      requestedId: options.baselineId ?? null,
      resolvedId: baselineId ?? null,
      set: baselineSet,
    },
    gate: {
      status: run.passFailStatus?.toLowerCase() ?? gate.status,
      thresholds: thresholdResponse.thresholds ?? null,
    },
    delta,
    findings: journal.findings ?? null,
    evidence: {
      reportId: report.reportId,
      reportType,
      format: options.evidenceFormat,
      output: options.evidenceOutput,
      contentType: downloaded.contentType,
      bytes: downloaded.buffer.length,
    },
  };
}

async function waitForTerminalRun(client: Pick<RecordsClient, 'get'>, options: ReleaseCheckOptions,
  dependencies: ReleaseCheckDependencies, journal: ArtifactJournal, initial: ValidationRun, statusUrl: string, pollInterval: number) {
  const now = dependencies.now ?? Date.now;
  const sleep = dependencies.sleep ?? ((milliseconds: number) => import('node:timers/promises').then(timers => timers.setTimeout(milliseconds, undefined, { signal: dependencies.signal })));
  const deadline = now() + options.jobTimeoutMs;
  let run = initial;
  while (!isTerminal(run)) {
    dependencies.signal?.throwIfAborted();
    if (now() >= deadline) throw CLIError.timeout(options.jobTimeoutMs, statusUrl);
    await sleep(Math.min(pollInterval, Math.max(0, deadline - now())));
    dependencies.signal?.throwIfAborted();
    if (now() >= deadline) throw CLIError.timeout(options.jobTimeoutMs, statusUrl);
    const status = await client.get<{ run?: ValidationRun }>(statusUrl);
    if (!status.run) throw CLIError.serverError(`Records returned no state for validation run ${run.id}.`);
    assertRunScope(status.run, options, run);
    run = status.run; journal.run = run;
    dependencies.onProgress?.(run);
  }
  return run;
}
