import {
  createDefaultEngineValidationSettings as createDefaultValidationSettings,
  type ValidationIssue,
} from '@records-fhir/validation-types';
import { createFilesystemProfileSource, getProfileSource, getRecordsValidatorClass, setEngineLogger, setProfileSource } from '@records-fhir/validator';
import { boundedRead, inventory, inventoryHash } from './files.js';
import path from 'node:path';

export const PROJECT_ASPECTS = ['structural', 'profile', 'terminology', 'invariant', 'reference', 'metadata'] as const;
export function projectSettings(dependencies: Record<string, string>) {
  const settings = createDefaultValidationSettings('R4');
  settings.profileSources = { simplifier: false, packageRegistry: false };
  if (!settings.packageDownload) throw new Error('Package settings are missing');
  settings.packageDownload.autoDownload = false;
  settings.terminologyServers = [];
  settings.terminologyResolution = { ...settings.terminologyResolution, strategy: 'local-only',
    reportUnverifiedBindings: true, strictUnverifiedRequiredBindings: true };
  for (const [aspect, configuration] of Object.entries(settings.aspects)) configuration.enabled = PROJECT_ASPECTS.some(selected => selected === aspect);
  settings.autoApplyCustomRules = false;
  settings.packageDownload.pinnedVersions = dependencies;
  return settings;
}
export async function engineFingerprint() {
  const entry = new URL(import.meta.resolve('@records-fhir/validator'));
  const { fileURLToPath } = await import('node:url');
  const root = path.dirname(fileURLToPath(entry));
  const manifest = JSON.parse((await boundedRead(path.join(root, '..', 'package.json'))).toString('utf8')) as { version: string };
  return { version: manifest.version, contentSha256: inventoryHash(await inventory(root)),
    node: process.versions.node, platform: process.platform, architecture: process.arch };
}
export type ProjectValidation = { raw: ValidationIssue[]; effective: ValidationIssue[]; aspects: string[] };
export async function projectValidator(cache: string, dependencies: Record<string, string>) {
  const previous = getProfileSource();
  setEngineLogger({ debug() {}, info() {}, warn() {}, error() {} });
  setProfileSource(createFilesystemProfileSource({ packageDirs: [cache], packageVersionPins: dependencies }));
  const Validator = await getRecordsValidatorClass();
  const validator = new Validator({ bundledProfilesPath: cache, packageCachePath: cache, autoDownload: false,
    packageVersionPins: dependencies, terminologyPackageDirectories: [cache], timeout: 30_000,
    prewarmProfileSource: false, preloadPackageInventory: false });
  const settings = projectSettings(dependencies);
  return { settings,
    async validate(resource: Record<string, unknown>, signal?: AbortSignal): Promise<ProjectValidation> {
      if (signal?.aborted) throw new Error('Project validation stopped');
      const result = await validator.validateAspects(resource, { fhirVersion: 'R4', settings, aspects: [...PROJECT_ASPECTS],
        maxConcurrency: 1, shouldStop: () => Boolean(signal?.aborted) });
      const aspects = result.aspects.map(aspect => aspect.aspect);
      if (PROJECT_ASPECTS.some(aspect => !aspects.includes(aspect))) throw new Error('Requested validation aspects are missing');
      return { raw: result.aspects.flatMap(aspect => aspect.evidenceIssues ?? aspect.issues),
        effective: result.aspects.flatMap(aspect => aspect.issues), aspects };
    }, close() { setProfileSource(previous); } };
}
