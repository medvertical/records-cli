import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { InvalidArgumentError, type Command } from 'commander';
import { RecordsClient } from '../client.js';
import { resolveOptions } from '../config.js';
import { CLIError } from '../errors.js';
import { OutputFormatter, statusEmoji } from '../output.js';
import { executeReleaseCheck, type EvidenceFormat, type ReleaseCheckResult } from '../release-check.js';
import { ExitCode, type ExitCodeValue } from '../types.js';
import { readGitHubFindingManifest, verifyGitHubFindings, type GitHubFindingVerificationResult } from '../verify-findings.js';
import type { SynderaiArtifactKind } from '../modules/generator-fsh/synderai-templates.js';
import {
  AIDBOX_SYNDERAI_BASE_URL,
  AIDBOX_CREATED_AT_EXTENSION_URL,
  DATASET_TAG_SYSTEM,
  PUBLICATION_TAG_SYSTEM,
  assertSafeAidboxUrl,
  assertValidTag,
  buildTemplateHintsFromFindings,
  cleanupCreatedAidboxBundles,
  normalizeBundleForHash,
  resolveSynderaiInputs,
  uploadBundlesToAidbox,
  type SynderaiUploadReceipt,
} from '../modules/generator-fsh/synderai-check-helpers.js';

export {
  AIDBOX_CREATED_AT_EXTENSION_URL,
  AIDBOX_SYNDERAI_BASE_URL,
  DATASET_TAG_SYSTEM,
  PUBLICATION_TAG_SYSTEM,
  assertSafeAidboxUrl,
  assertValidTag,
  normalizeBundleForHash,
  resolveSynderaiInputs,
  uploadBundlesToAidbox,
};

export interface SynderaiCheckOptions {
  artifact?: SynderaiArtifactKind;
  inputDir?: string;
  manifest?: string;
  allJson?: boolean;
  uploadAidbox?: boolean;
  aidboxUrl?: string;
  uploadMethod?: 'conditional-post' | 'put';
  tag?: string;
  serverId?: number;
  environment?: string;
  baselineId?: number;
  useBaseline?: boolean;
  setBaseline?: boolean;
  outputDir: string;
  evidenceFormat: EvidenceFormat;
  findingsMode: 'effective' | 'raw' | 'grouped';
  includeResourceIds?: boolean;
  issueManifest?: string;
  cleanupUploaded?: boolean;
  jobTimeoutMs: number;
  pollIntervalMs: number;
  dryRun?: boolean;
}

export interface SynderaiCheckSummary {
  schemaVersion: 1;
  mode: 'dry-run' | 'execute';
  artifact: SynderaiArtifactKind | null;
  publicationTag: string | null;
  searchFilterTag: string | null;
  documents: number;
  entries: number;
  upload: {
    performed: boolean;
    targetUrl: string;
    created: number;
    existing: number;
    readbackVerified: boolean;
    receipts: Array<Omit<SynderaiUploadReceipt, 'resourceId' | 'versionId'> & { resourceRef: string }>;
  } | null;
  releaseCheck: {
    runId: number;
    status: ReleaseCheckResult['status'];
    gateStatus: string;
    evidenceOutput: string;
    findingsOutput: string | null;
  } | null;
  verification: {
    verificationRunId: number;
    success: boolean;
    exitCode: ExitCodeValue;
    output: string | null;
    issues: Array<{ url: string; status: string }>;
  } | null;
  cleanup: {
    performed: boolean;
    eligible: number;
    deleted: number;
    existingPreserved: number;
  } | null;
  templateHints: ReturnType<typeof buildTemplateHintsFromFindings>;
  exitCode: ExitCodeValue;
}

export async function executeSynderaiCheck(
  options: SynderaiCheckOptions,
  dependencies: {
    client?: Pick<RecordsClient, 'get' | 'post' | 'getBinary'>;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    now?: () => Date;
  } = {},
): Promise<SynderaiCheckSummary> {
  const { publicationTag: resolvedTag, bundles } = await resolveSynderaiInputs(options);
  const now = (dependencies.now ?? (() => new Date()))();
  const publicationTag = resolvedTag ?? (
    options.uploadAidbox
      ? `synderai-${(options.artifact ?? 'check').toLowerCase()}-${now.toISOString().replace(/[:.]/g, '-')}`
      : null
  );
  const aidboxUrl = assertSafeAidboxUrl(options.aidboxUrl ?? AIDBOX_SYNDERAI_BASE_URL);
  const outputDir = path.resolve(options.outputDir);
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  const searchFilterTag = publicationTag ? `${PUBLICATION_TAG_SYSTEM}|${publicationTag}` : null;
  const entries = bundles.reduce((sum, b) => sum + b.entries, 0);

  if (options.dryRun) {
    const summary: SynderaiCheckSummary = {
      schemaVersion: 1, mode: 'dry-run', artifact: options.artifact ?? null, publicationTag, searchFilterTag,
      documents: bundles.length, entries,
      upload: options.uploadAidbox ? { performed: false, targetUrl: aidboxUrl, created: 0, existing: 0, readbackVerified: false, receipts: [] } : null,
      releaseCheck: null, verification: null, cleanup: null,
      templateHints: buildTemplateHintsFromFindings(null, options.artifact), exitCode: ExitCode.PASS,
    };
    await writeFile(path.join(outputDir, 'synderai-check-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
    return summary;
  }

  if (!options.serverId) throw CLIError.invalidInput('--server-id is required unless --dry-run is set.');
  if (!dependencies.client) throw CLIError.invalidInput('Records client is required for live validation.');

  const uploadReceipts: SynderaiUploadReceipt[] = [];
  const findingsOutput = path.join(outputDir, 'findings.json');
  const evidenceOutput = path.join(outputDir, `evidence.${options.evidenceFormat}`);
  const diagnosticsOutput = path.join(outputDir, 'diagnostics.json');

  let cleanedUp = false;
  let completed = false;
  try {
    if (options.uploadAidbox) {
      await uploadBundlesToAidbox(bundles, publicationTag!, {
        baseUrl: aidboxUrl,
        uploadMethod: options.uploadMethod ?? 'conditional-post',
        env: dependencies.env,
        fetchImpl: dependencies.fetchImpl,
        onReceipt: receipt => { uploadReceipts.push(receipt); },
      });
    }

    const releaseResult: ReleaseCheckResult = await executeReleaseCheck(dependencies.client, {
      serverId: options.serverId, environment: options.environment, baselineId: options.baselineId,
      useBaseline: options.useBaseline === true, setBaseline: options.setBaseline === true, resourceTypes: ['Bundle'],
      ...(searchFilterTag ? { searchFilters: { _tag: searchFilterTag } } : {}),
      ...(options.uploadAidbox ? { resourceTypeCounts: { Bundle: bundles.length }, resourceTypeCountsAuthoritative: true, forceFullScan: true } : {}),
      jobTimeoutMs: options.jobTimeoutMs, pollIntervalMs: options.pollIntervalMs,
      evidenceFormat: options.evidenceFormat, evidenceOutput, findingsOutput, findingsMode: options.findingsMode,
      includeResourceIds: options.includeResourceIds === true, diagnosticsOutput,
    });

    let verificationResult: GitHubFindingVerificationResult | null = null;
    let verificationOutput: string | null = null;
    if (options.issueManifest) {
      verificationResult = await verifyGitHubFindings(dependencies.client, readGitHubFindingManifest(path.resolve(options.issueManifest)), releaseResult.run.id);
      verificationOutput = path.join(outputDir, 'finding-verification.json');
      await writeFile(verificationOutput, `${JSON.stringify(verificationResult, null, 2)}\n`, { mode: 0o600 });
    }

    const cleanupResult = options.uploadAidbox && options.cleanupUploaded
      ? { performed: true, ...(await cleanupCreatedAidboxBundles(uploadReceipts, { baseUrl: aidboxUrl, env: dependencies.env, fetchImpl: dependencies.fetchImpl })) }
      : null;
    if (cleanupResult) cleanedUp = true;

    const exitCode = [ExitCode.ERROR, ExitCode.FAIL, ExitCode.WARN, ExitCode.PASS]
      .find(code => code === releaseResult.exitCode || code === verificationResult?.exitCode) ?? ExitCode.ERROR;

    const summary: SynderaiCheckSummary = {
      schemaVersion: 1, mode: 'execute', artifact: options.artifact ?? null, publicationTag, searchFilterTag,
      documents: bundles.length, entries,
      upload: options.uploadAidbox ? {
        performed: true, targetUrl: aidboxUrl,
        created: uploadReceipts.filter(r => r.outcome === 'created').length,
        existing: uploadReceipts.filter(r => r.outcome === 'existing').length,
        readbackVerified: uploadReceipts.every(r => r.readbackVerified),
        receipts: uploadReceipts.map(({ resourceId: _id, versionId: _ver, ...rest }) => ({ ...rest, resourceRef: `Bundle/redacted:${rest.resourceIdentitySha256.slice(0, 16)}` })),
      } : null,
      releaseCheck: {
        runId: releaseResult.run.id, status: releaseResult.status, gateStatus: releaseResult.gate.status,
        evidenceOutput, findingsOutput: releaseResult.findings?.output ?? null,
      },
      verification: verificationResult ? {
        verificationRunId: verificationResult.verificationRunId, success: verificationResult.success,
        exitCode: verificationResult.exitCode, output: verificationOutput,
        issues: verificationResult.issues.map(issue => ({ url: issue.url, status: issue.status })),
      } : null,
      cleanup: cleanupResult,
      templateHints: buildTemplateHintsFromFindings(findingsOutput, options.artifact),
      exitCode,
    };
    await writeFile(path.join(outputDir, 'synderai-check-summary.json'), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });
    completed = true;
    return summary;
  } finally {
    if (!completed && !cleanedUp && options.uploadAidbox && options.cleanupUploaded && uploadReceipts.length) {
      await cleanupCreatedAidboxBundles(uploadReceipts, { baseUrl: aidboxUrl, env: dependencies.env, fetchImpl: dependencies.fetchImpl }).catch(() => undefined);
    }
  }
}

function parseArtifact(value?: string): SynderaiArtifactKind | undefined {
  if (!value) return undefined;
  const upper = value.toUpperCase();
  if (upper === 'LAB' || upper === 'EPS' || upper === 'HDR') return upper;
  throw new InvalidArgumentError('Expected artifact LAB, EPS, or HDR.');
}

function positiveInt(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new InvalidArgumentError('Expected a positive integer.');
  return parsed;
}

export function registerSynderaiCheckCommand(program: Command): void {
  program
    .command('synderai-check [artifact]')
    .description('Preset alias for `project-check --preset synderai` (RECENT-RESULTS/{LAB,EPS,HDR} or release manifests)')
    .option('--artifact <type>', 'SYNDERAI artifact type: LAB, EPS, or HDR', parseArtifact)
    .option('--input-dir <directory>', 'Directory with generated Bundle-*.json files (defaults to RECENT-RESULTS/<ARTIFACT>)')
    .option('--manifest <path>', 'SYNDERAI release manifest JSON (alternative to --artifact/--input-dir)')
    .option('--all-json', 'Include all *.json files in --input-dir instead of only Bundle-*.json')
    .option('--upload-aidbox', 'Upload tagged Bundles idempotently to Aidbox R4 with readback SHA-256 verification')
    .option('--aidbox-url <url>', 'Aidbox R4 FHIR endpoint', AIDBOX_SYNDERAI_BASE_URL)
    .option('--upload-method <method>', 'Aidbox upload method: conditional-post or put', value => {
      if (value === 'conditional-post' || value === 'put') return value;
      throw new InvalidArgumentError('Expected conditional-post or put.');
    }, 'conditional-post')
    .option('--tag <tag>', 'Release publication _tag value')
    .option('--server-id <id>', 'Records FHIR server ID', positiveInt)
    .option('--environment <name>', 'Records validation environment')
    .option('--baseline-id <id>', 'Baseline run ID', positiveInt)
    .option('--use-baseline', 'Resolve active baseline for server/environment')
    .option('--set-baseline', 'Promote run to baseline only when gate passes')
    .option('--output-dir <directory>', 'Destination for findings.json, evidence.json, and summary', 'synderai-check-output')
    .option('--evidence-format <format>', 'Evidence format: json, pdf, or csv', value => {
      if (value === 'json' || value === 'pdf' || value === 'csv') return value;
      throw new InvalidArgumentError('Expected json, pdf, or csv.');
    }, 'json')
    .option('--findings-mode <mode>', 'effective, raw, or grouped', value => {
      if (value === 'effective' || value === 'raw' || value === 'grouped') return value;
      throw new InvalidArgumentError('Expected effective, raw, or grouped.');
    }, 'effective')
    .option('--include-resource-ids', 'Include source resource IDs in findings.json')
    .option('--issue-manifest <path>', 'GitHub finding manifest JSON for verify-findings')
    .option('--cleanup-uploaded', 'Delete only newly created Aidbox Bundles after terminal release-check')
    .option('--job-timeout <ms>', 'Maximum validation wait in milliseconds', positiveInt, 30 * 60 * 1000)
    .option('--poll-interval <ms>', 'Polling interval in milliseconds', positiveInt, 5000)
    .option('--dry-run', 'Inspect inputs and map .fsh.twig candidate hints without uploading or calling Records')
    .action(async (positionalArtifact: string | undefined, commandOptions, cmd) => {
      const globalOptions = resolveOptions(cmd.optsWithGlobals());
      const out = new OutputFormatter(globalOptions);
      try {
        const artifact = commandOptions.artifact ?? parseArtifact(positionalArtifact);
        if (!commandOptions.dryRun && !globalOptions.authToken?.startsWith('records_')) {
          throw CLIError.invalidInput('synderai-check requires a tenant-bound Records release-check API key unless --dry-run is set.', 'Set RECORDS_AUTH_TOKEN to a workspace-issued records_… key.');
        }
        const summary = await executeSynderaiCheck({
          artifact, inputDir: commandOptions.inputDir, manifest: commandOptions.manifest, allJson: commandOptions.allJson === true,
          uploadAidbox: commandOptions.uploadAidbox === true, aidboxUrl: commandOptions.aidboxUrl, uploadMethod: commandOptions.uploadMethod,
          tag: commandOptions.tag, serverId: commandOptions.serverId, environment: commandOptions.environment, baselineId: commandOptions.baselineId,
          useBaseline: commandOptions.useBaseline === true, setBaseline: commandOptions.setBaseline === true, outputDir: commandOptions.outputDir,
          evidenceFormat: commandOptions.evidenceFormat, findingsMode: commandOptions.findingsMode, includeResourceIds: commandOptions.includeResourceIds === true,
          issueManifest: commandOptions.issueManifest, cleanupUploaded: commandOptions.cleanupUploaded === true,
          jobTimeoutMs: commandOptions.jobTimeout, pollIntervalMs: commandOptions.pollInterval, dryRun: commandOptions.dryRun === true,
        }, { client: commandOptions.dryRun ? undefined : new RecordsClient(globalOptions) });

        if (globalOptions.json) out.printResult(summary);
        else {
          out.printHuman('');
          out.printStatus(statusEmoji(summary.exitCode), `SYNDERAI check ${summary.mode === 'dry-run' ? 'DRY-RUN' : summary.releaseCheck?.status.toUpperCase() ?? 'DONE'}`);
          out.printKeyValue([
            ['Artifact', summary.artifact ?? 'manifest'], ['Documents', summary.documents], ['Entries', summary.entries],
            ['Publication Tag', summary.publicationTag ?? 'none'], ['Run ID', summary.releaseCheck?.runId ?? 'dry-run'],
            ['Evidence', summary.releaseCheck?.evidenceOutput ?? 'none'], ['Findings', summary.releaseCheck?.findingsOutput ?? 'none'],
            ['Candidate .fsh.twig', summary.templateHints.templates.slice(0, 5).join(', ') || 'none'],
          ]);
        }
        process.exitCode = summary.exitCode;
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
