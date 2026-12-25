import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import {
  calculateValidationIssueScore, isErrorValidationSeverity, isInformationValidationSeverity,
} from '@records-fhir/validation-types';
import { RecordsClient } from '../client.js';
import { CLIError } from '../errors.js';
import { validateWithEngine } from '../engine-validator.js';
import { validateLocally, type ValidationIssue } from '../local-validator.js';
import type { GlobalOptions } from '../types.js';
import { parseFhirResource } from './validate-file-input.js';
import type {
  DetailedValidationApiResponse,
  DetailedValidationResult,
  FileValidationResult,
  ValidateFileCommandOptions,
} from './validate-file-types.js';

function failureResult(
  file: string,
  code: string,
  message: string,
  mode: FileValidationResult['mode'] = 'local',
  resourceType = 'unknown',
): FileValidationResult {
  return {
    file: basename(file),
    resourceType,
    issues: [{ severity: 'error', code, message }],
    score: 0,
    mode,
  };
}

function getResourceType(resource: Record<string, unknown>): string {
  return typeof resource.resourceType === 'string' ? resource.resourceType : 'unknown';
}

function scoreIssues(issues: ValidationIssue[]): number {
  return calculateValidationIssueScore(
    issues.filter(issue => isErrorValidationSeverity(issue.severity)).length,
    issues.filter(issue => issue.severity === 'warning').length,
    issues.filter(issue => isInformationValidationSeverity(issue.severity)).length,
  );
}

type ReadResourceResult =
  | { ok: true; resource: Record<string, unknown> }
  | { ok: false; result: FileValidationResult };

const MAX_VALIDATE_FILE_BYTES = 20 * 1024 * 1024;

function readResource(file: string): ReadResourceResult {
  let raw: string;
  try {
    const stats = statSync(file);
    if (stats.size > MAX_VALIDATE_FILE_BYTES) {
      return {
        ok: false,
        result: failureResult(file, 'file-too-large', `File exceeds ${MAX_VALIDATE_FILE_BYTES} byte limit`),
      };
    }
    raw = readFileSync(file, 'utf-8');
  } catch {
    return { ok: false, result: failureResult(file, 'file-read-error', `Cannot read file: ${file}`) };
  }
  try {
    return { ok: true, resource: parseFhirResource(raw) };
  } catch (error) {
    const message = error instanceof TypeError || error instanceof RangeError
      ? error.message
      : 'Malformed JSON syntax';
    return { ok: false, result: failureResult(file, 'json-parse-error', `Invalid FHIR JSON: ${message}`) };
  }
}

function unwrapDetailedValidationResult(response: DetailedValidationApiResponse): DetailedValidationResult {
  return response.data ?? response;
}

async function validateRemote(
  file: string,
  resource: Record<string, unknown>,
  commandOptions: ValidateFileCommandOptions,
  client: RecordsClient,
): Promise<FileValidationResult> {
  const resourceType = getResourceType(resource);
  try {
    const body: Record<string, unknown> = {
      resource,
      fhirVersion: commandOptions.fhirVersion ?? 'R4',
    };
    if (commandOptions.profile) body.profile = commandOptions.profile;
    const response = await client.post<DetailedValidationApiResponse>(
      '/api/validation/validate-resource-detailed',
      body,
    );
    const result = unwrapDetailedValidationResult(response);
    const issues = result.issues ?? [];
    const score = result.summary?.score
      ?? result.overallScore
      ?? result.validationScore
      ?? scoreIssues(issues);
    return { file: basename(file), resourceType, issues, score, mode: 'full' };
  } catch (error) {
    if (error instanceof CLIError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw CLIError.serverError(`Remote validation failed: ${message}`);
  }
}

// R5-only top-level elements the engine flags as "unknown" when a resource is
// validated as R4 — enough signal to warn about a likely wrong-version run.
const R5_ONLY_TOP_LEVEL_ELEMENTS: Record<string, readonly string[]> = {
  Procedure: ['occurrenceDateTime', 'occurrencePeriod', 'occurrenceString', 'occurrenceAge', 'occurrenceRange', 'occurrenceTiming'],
  Encounter: ['actualPeriod'],
};

function warnIfLikelyR5(file: string, resource: Record<string, unknown>): void {
  const resourceType = getResourceType(resource);
  const candidates = Object.hasOwn(R5_ONLY_TOP_LEVEL_ELEMENTS, resourceType)
    ? R5_ONLY_TOP_LEVEL_ELEMENTS[resourceType]
    : [];
  const marker = candidates.find((element) => Object.hasOwn(resource, element));
  if (marker) {
    console.error(
      `Note: ${basename(file)} contains R5-style element ${resourceType}.${marker} but is being validated as R4. `
      + 'Pass --fhir-version R5 if this is an R5 resource.',
    );
  }
}

async function validateWithLocalEngine(
  file: string,
  resource: Record<string, unknown>,
  commandOptions: ValidateFileCommandOptions,
  quiet: boolean,
): Promise<FileValidationResult> {
  const resourceType = getResourceType(resource);
  try {
    if (!quiet && !commandOptions.fhirVersion) warnIfLikelyR5(file, resource);
    const issues = await validateWithEngine(resource, commandOptions.profile, commandOptions.fhirVersion ?? 'R4');
    return { file: basename(file), resourceType, issues, score: scoreIssues(issues), mode: 'engine' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return failureResult(file, 'engine-error', `Engine validation failed: ${message}`, 'engine', resourceType);
  }
}

async function validateFile(
  file: string,
  commandOptions: ValidateFileCommandOptions,
  remoteClient: RecordsClient | undefined,
  quiet: boolean,
): Promise<FileValidationResult> {
  const readResult = readResource(file);
  if (!readResult.ok) return readResult.result;
  const { resource } = readResult;
  if (commandOptions.remote && remoteClient) {
    return validateRemote(file, resource, commandOptions, remoteClient);
  }
  if (commandOptions.engine || commandOptions.profile) {
    return validateWithLocalEngine(file, resource, commandOptions, quiet);
  }
  const issues = await validateLocally(resource, commandOptions.fhirVersion ?? 'R4');
  return {
    file: basename(file),
    resourceType: getResourceType(resource),
    issues,
    score: scoreIssues(issues),
    mode: 'local',
  };
}

export async function validateFiles(
  files: string[],
  commandOptions: ValidateFileCommandOptions,
  globalOptions: GlobalOptions,
): Promise<FileValidationResult[]> {
  const remoteClient = commandOptions.remote ? new RecordsClient(globalOptions) : undefined;
  const results: FileValidationResult[] = [];
  for (const file of files) results.push(await validateFile(file, commandOptions, remoteClient, globalOptions.quiet));
  return results;
}
