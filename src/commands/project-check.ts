import { InvalidArgumentError, type Command } from 'commander';
import { RecordsClient } from '../client.js';
import { resolveOptions } from '../config.js';
import { CLIError } from '../errors.js';
import { OutputFormatter, statusEmoji } from '../output.js';
import type { EvidenceFormat } from '../release-check.js';
import type { SynderaiArtifactKind } from '../modules/generator-fsh/synderai-templates.js';
import {
  AIDBOX_SYNDERAI_BASE_URL,
  executeSynderaiCheck,
  type SynderaiCheckOptions,
  type SynderaiCheckSummary,
} from './synderai-check.js';

export type ProjectCheckPreset = 'synderai';

export const PROJECT_CHECK_PRESETS: readonly ProjectCheckPreset[] = ['synderai'] as const;

export function parseProjectCheckPreset(value: string): ProjectCheckPreset {
  const normalized = value.trim().toLowerCase();
  if (normalized === 'synderai') return normalized;
  throw new InvalidArgumentError(
    `Unknown project-check preset "${value}". Supported presets: ${PROJECT_CHECK_PRESETS.join(', ')}.`,
  );
}

export interface ProjectCheckOptions extends SynderaiCheckOptions {
  preset: ProjectCheckPreset;
}

export async function executeProjectCheck(
  options: ProjectCheckOptions,
  dependencies: {
    client?: Pick<RecordsClient, 'get' | 'post' | 'getBinary'>;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
    now?: () => Date;
  } = {},
): Promise<SynderaiCheckSummary> {
  switch (options.preset) {
    case 'synderai':
      return executeSynderaiCheck(options, dependencies);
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

export function registerProjectCheckCommand(program: Command): void {
  program
    .command('project-check [artifact]')
    .description('Run a preset-backed project validation and release-gate workflow against Records')
    .requiredOption('--preset <name>', `Project workflow preset (${PROJECT_CHECK_PRESETS.join(', ')})`, parseProjectCheckPreset)
    .option('--artifact <type>', 'Artifact type for the selected preset (e.g. LAB, EPS, or HDR)', parseArtifact)
    .option('--input-dir <directory>', 'Directory with generated Bundle-*.json files')
    .option('--manifest <path>', 'Project release manifest JSON')
    .option('--all-json', 'Include all *.json files in --input-dir instead of only Bundle-*.json')
    .option('--upload-aidbox', 'Upload tagged Bundles idempotently to Aidbox R4 with readback verification')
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
    .option('--output-dir <directory>', 'Destination for findings.json, evidence.json, and summary', 'project-check-output')
    .option('--evidence-format <format>', 'Evidence format: json, pdf, or csv', value => {
      if (value === 'json' || value === 'pdf' || value === 'csv') return value as EvidenceFormat;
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
    .option('--dry-run', 'Inspect inputs and map template candidate hints without uploading or calling Records')
    .action(async (positionalArtifact: string | undefined, commandOptions, cmd) => {
      const globalOptions = resolveOptions(cmd.optsWithGlobals());
      const out = new OutputFormatter(globalOptions);
      try {
        const artifact = commandOptions.artifact ?? parseArtifact(positionalArtifact);
        if (!commandOptions.dryRun && !globalOptions.authToken?.startsWith('records_')) {
          throw CLIError.invalidInput(
            'project-check requires a tenant-bound Records release-check API key unless --dry-run is set.',
            'Set RECORDS_AUTH_TOKEN to a workspace-issued records_… key.',
          );
        }
        const summary = await executeProjectCheck({
          preset: commandOptions.preset,
          artifact,
          inputDir: commandOptions.inputDir,
          manifest: commandOptions.manifest,
          allJson: commandOptions.allJson === true,
          uploadAidbox: commandOptions.uploadAidbox === true,
          aidboxUrl: commandOptions.aidboxUrl,
          uploadMethod: commandOptions.uploadMethod,
          tag: commandOptions.tag,
          serverId: commandOptions.serverId,
          environment: commandOptions.environment,
          baselineId: commandOptions.baselineId,
          useBaseline: commandOptions.useBaseline === true,
          setBaseline: commandOptions.setBaseline === true,
          outputDir: commandOptions.outputDir,
          evidenceFormat: commandOptions.evidenceFormat,
          findingsMode: commandOptions.findingsMode,
          includeResourceIds: commandOptions.includeResourceIds === true,
          issueManifest: commandOptions.issueManifest,
          cleanupUploaded: commandOptions.cleanupUploaded === true,
          jobTimeoutMs: commandOptions.jobTimeout,
          pollIntervalMs: commandOptions.pollInterval,
          dryRun: commandOptions.dryRun === true,
        }, { client: commandOptions.dryRun ? undefined : new RecordsClient(globalOptions) });

        if (globalOptions.json) out.printResult(summary);
        else {
          out.printHuman('');
          out.printStatus(
            statusEmoji(summary.exitCode),
            `Project check (${commandOptions.preset}) ${summary.mode === 'dry-run' ? 'DRY-RUN' : summary.releaseCheck?.status.toUpperCase() ?? 'DONE'}`,
          );
          out.printKeyValue([
            ['Preset', commandOptions.preset],
            ['Artifact', summary.artifact ?? 'manifest'],
            ['Documents', summary.documents],
            ['Entries', summary.entries],
            ['Publication Tag', summary.publicationTag ?? 'none'],
            ['Run ID', summary.releaseCheck?.runId ?? 'dry-run'],
            ['Evidence', summary.releaseCheck?.evidenceOutput ?? 'none'],
            ['Findings', summary.releaseCheck?.findingsOutput ?? 'none'],
          ]);
        }
        process.exitCode = summary.exitCode;
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
