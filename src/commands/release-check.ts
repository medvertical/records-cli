import { resolve } from 'node:path';
import { InvalidArgumentError, type Command } from 'commander';
import { RecordsClient } from '../client.js';
import { resolveOptions } from '../config.js';
import { CLIError } from '../errors.js';
import { OutputFormatter, statusEmoji } from '../output.js';
import {
  executeReleaseCheck,
  type EvidenceFormat,
} from '../release-check.js';
import { releaseCheckErrorJUnit, releaseCheckJUnit } from '../release-check-junit.js';

function positiveInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new InvalidArgumentError('Expected a positive integer.');
  return parsed;
}

function nonNegativeInteger(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) throw new InvalidArgumentError('Expected a non-negative integer.');
  return parsed;
}

function outputFormat(value: string): 'human' | 'json' | 'junit' {
  if (value === 'human' || value === 'json' || value === 'junit') return value;
  throw new InvalidArgumentError('Expected human, json, or junit.');
}

function evidenceFormat(value: string): EvidenceFormat {
  if (value === 'json' || value === 'pdf' || value === 'csv') return value;
  throw new InvalidArgumentError('Expected json, pdf, or csv.');
}

function parseResourceTypes(value?: string): string[] | undefined {
  const values = value?.split(',').map(item => item.trim()).filter(Boolean);
  return values && values.length > 0 ? values : undefined;
}

function collectSearchFilter(value: string, previous: Record<string, string>): Record<string, string> {
  const separator = value.indexOf('=');
  const name = value.slice(0, separator);
  const filterValue = value.slice(separator + 1);
  if (separator < 1 || !/^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(name)
    || ['__proto__', 'constructor', 'prototype'].includes(name)
    || filterValue.length < 1 || filterValue.length > 4096) {
    throw new InvalidArgumentError('Expected a FHIR search name=value with a nonempty value of at most 4096 characters.');
  }
  if (Object.hasOwn(previous, name)) {
    throw new InvalidArgumentError(`Search filter ${name} was supplied more than once; combine its values explicitly.`);
  }
  if (Object.keys(previous).length >= 50) throw new InvalidArgumentError('At most 50 search filters are supported.');
  return { ...previous, [name]: filterValue };
}

function parseResourceTypeCounts(value?: string): Record<string, number> | undefined {
  if (!value) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw CLIError.invalidInput('--resource-type-counts must be a JSON object, for example {"Patient":10}.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw CLIError.invalidInput('--resource-type-counts must be a JSON object.');
  }
  const entries = Object.entries(parsed);
  if (entries.some(([key, count]) => !key || !Number.isInteger(count) || Number(count) < 0)) {
    throw CLIError.invalidInput('Every resource-type count must be a non-negative integer.');
  }
  return Object.fromEntries(entries) as Record<string, number>;
}

function envMilliseconds(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function registerReleaseCheckCommand(program: Command): void {
  program
    .command('release-check')
    .description('Run an authenticated validation gate, compare its baseline, and download evidence')
    .requiredOption('--server-id <id>', 'FHIR server ID', positiveInteger)
    .option('--environment <name>', 'Validation environment')
    .option('--baseline-id <id>', 'Use this completed run as the baseline', positiveInteger)
    .option('--use-baseline', 'Resolve and use the active baseline for the server/environment')
    .option('--set-baseline', 'Promote this run to baseline only when the release check passes')
    .option('--resource-types <types>', 'Comma-separated resource types to validate')
    .option('--search-filter <name=value>', 'FHIR search filter for the run scope (repeat for distinct names)', collectSearchFilter, {})
    .option('--resource-type-counts <json>', 'Authoritative resource counts supplied by orchestration')
    .option('--counts-authoritative', 'Treat --resource-type-counts as authoritative')
    .option('--force-full-scan', 'Disable incremental fingerprint reuse for this run')
    .option('--idempotency-key <key>', 'Stable trigger key for safe CI retries (generated when omitted)')
    .option('--job-timeout <ms>', 'Maximum total wait for the validation job', positiveInteger, envMilliseconds('RECORDS_RELEASE_CHECK_TIMEOUT_MS', 30 * 60 * 1000))
    .option('--poll-interval <ms>', 'Run-status polling interval', nonNegativeInteger, 5000)
    .option('--evidence-format <format>', 'Evidence format: json, pdf, csv', evidenceFormat, 'json')
    .option('--evidence-output <path>', 'Downloaded evidence destination')
    .option('--findings-output <path>', 'Complete findings export destination', 'records-findings.json')
    .option('--findings-mode <mode>', 'effective or raw (raw includes suppressed findings)', value => {
      if (value === 'effective' || value === 'raw') return value;
      throw new InvalidArgumentError('Expected effective or raw.');
    }, 'effective')
    .option('--include-resource-ids', 'Include source resource IDs in the findings export')
    .option('--diagnostics-output <path>', 'Operational failure metadata destination', 'records-release-error.json')
    .option('--format <format>', 'Result format: human, json, junit', outputFormat, 'human')
    .action(async (commandOptions, cmd) => {
      const globalOptions = resolveOptions(cmd.optsWithGlobals());
      const format = globalOptions.json ? 'json' : commandOptions.format as 'human' | 'json' | 'junit';
      const out = new OutputFormatter({ ...globalOptions, json: format === 'json' });

      try {
        if (!globalOptions.authToken?.startsWith('records_')) {
          throw CLIError.invalidInput(
            'release-check requires a tenant-bound Records release-check API key.',
            'Set RECORDS_AUTH_TOKEN to a workspace-issued records_… key.',
          );
        }
        const evidenceOutput = resolve(
          commandOptions.evidenceOutput ?? `records-evidence.${commandOptions.evidenceFormat}`,
        );
        const client = new RecordsClient(globalOptions);
        const result = await executeReleaseCheck(client, {
          serverId: commandOptions.serverId,
          environment: commandOptions.environment,
          baselineId: commandOptions.baselineId,
          useBaseline: commandOptions.useBaseline === true,
          setBaseline: commandOptions.setBaseline === true,
          resourceTypes: parseResourceTypes(commandOptions.resourceTypes),
          searchFilters: Object.keys(commandOptions.searchFilter).length ? commandOptions.searchFilter : undefined,
          resourceTypeCounts: parseResourceTypeCounts(commandOptions.resourceTypeCounts),
          resourceTypeCountsAuthoritative: commandOptions.countsAuthoritative === true,
          forceFullScan: commandOptions.forceFullScan === true,
          jobTimeoutMs: commandOptions.jobTimeout,
          pollIntervalMs: commandOptions.pollInterval,
          evidenceFormat: commandOptions.evidenceFormat,
          evidenceOutput,
          idempotencyKey: commandOptions.idempotencyKey,
          findingsOutput: resolve(commandOptions.findingsOutput),
          findingsMode: commandOptions.findingsMode,
          includeResourceIds: commandOptions.includeResourceIds === true,
          diagnosticsOutput: resolve(commandOptions.diagnosticsOutput),
        }, {
          onProgress: (run) => {
            if (format !== 'human') return;
            out.printStatus('⏳', `Run ${run.id}: ${String(run.stateData?.status ?? run.passFailStatus ?? 'pending')}`);
          },
        });

        if (format === 'json') {
          out.printResult(result);
        } else if (format === 'junit') {
          console.log(releaseCheckJUnit(result));
        } else {
          out.printHuman('');
          out.printStatus(statusEmoji(result.exitCode), `Release check ${result.status.toUpperCase()} — run ${result.run.id}`);
          out.printKeyValue([
            ['Gate', result.gate.status],
            ['Baseline', result.baseline.resolvedId ?? 'none'],
            ['Regression', result.delta?.regression?.detected ? 'detected' : result.delta ? 'none' : 'not compared'],
            ['Evidence', result.evidence.output],
            ['Findings', result.findings?.output ?? 'none'],
          ]);
          if (commandOptions.setBaseline && !result.baseline.set) {
            out.printHuman('  Baseline was not changed because the release check did not pass.');
          }
        }
        process.exitCode = result.exitCode;
      } catch (error) {
        if (format === 'junit') {
          console.log(releaseCheckErrorJUnit(error));
          process.exitCode = 3;
          return;
        }
        process.exitCode = out.printError(error);
      }
    });
}
