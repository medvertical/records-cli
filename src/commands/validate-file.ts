import { isErrorValidationSeverity } from '@records-fhir/validation-types';
import { InvalidArgumentError, type Command } from 'commander';
import { resolveOptions } from '../config.js';
import { CLIError } from '../errors.js';
import { exitAfterStdoutFlush, OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import { collectJsonFiles } from './validate-file-input.js';
import { printValidationResults } from './validate-file-output.js';
import { validateFiles } from './validate-file-runner.js';
import type { FhirVersion, ValidateFileCommandOptions, ValidationOutputFormat } from './validate-file-types.js';

function outputFormat(value: string): ValidationOutputFormat {
  if (value === 'human' || value === 'json' || value === 'junit') return value;
  throw new InvalidArgumentError('Expected human, json, or junit.');
}

function fhirVersion(value: string): FhirVersion {
  const normalized = value.toUpperCase();
  if (normalized === 'R4' || normalized === 'R5' || normalized === 'R6') return normalized;
  throw new InvalidArgumentError('Expected R4, R5, or R6.');
}

async function executeValidateFile(
  inputPath: string,
  commandOptions: ValidateFileCommandOptions,
  command: Command,
): Promise<void> {
  const globalOptions = resolveOptions(command.optsWithGlobals());
  const format = globalOptions.json ? 'json' : commandOptions.format;
  const out = new OutputFormatter({ ...globalOptions, json: format === 'json' });
  let exitCode: number;
  try {
    if (commandOptions.remote && !globalOptions.authToken?.startsWith('records_')) {
      throw CLIError.invalidInput(
        'Remote validation requires a tenant-bound Records API key.',
        'Set RECORDS_AUTH_TOKEN to a workspace-issued records_… key.',
      );
    }
    const files = collectJsonFiles(inputPath);
    if (files.length === 0) throw CLIError.invalidInput('No JSON files found', `Check path: ${inputPath}`);
    const results = await validateFiles(files, commandOptions, globalOptions);
    printValidationResults(out, format, results);
    exitCode = results.some((result) => result.issues.some((issue) => isErrorValidationSeverity(issue.severity)))
      ? ExitCode.FAIL
      : ExitCode.PASS;
  } catch (error) {
    exitCode = out.printError(error);
  }
  exitAfterStdoutFlush(exitCode);
}

export function registerValidateFileCommand(program: Command): void {
  program
    .command('validate-file')
    .description('Validate FHIR resource files locally via @records-fhir/validator or via the scoped Records API')
    .argument('<path>', 'JSON file or directory to validate')
    .option('--profile <url>', 'Validate against a specific profile URL')
    .option('--format <type>', 'Output format: human, json, junit', outputFormat, 'human')
    .option('--engine', 'Run full multi-aspect local validation via @records-fhir/validator (default runs structural check)')
    .option('--fhir-version <version>', 'FHIR version for --engine and --remote validation: R4, R5, or R6 (default: R4)', fhirVersion)
    .option('--remote', 'Require the scoped Records live-validation API (no local fallback)')
    .action(executeValidateFile);
}
