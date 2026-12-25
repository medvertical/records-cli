/**
 * Engine-Backed Validator (CLI)
 *
 * Thin wrapper around `@records-fhir/validator` that gives the CLI a
 * "real" structural + profile validation path without requiring the
 * Records API. Uses a filesystem-only ProfileSource so the engine can
 * resolve profiles from local IG packages on disk; no DB, no HTTP.
 *
 * For the freemium pitch: the legacy `local-validator.ts` (compact
 * R4-schema check) is still the default. Pass `--engine` to opt into
 * this richer validation path. Future versions will swap the default
 * once bundled-profile shipping inside the CLI package is sorted.
 */
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
import { homedir } from 'os';
import { dirname, resolve, join } from 'path';
import { existsSync } from 'fs';
import {
    setProfileSource,
    setEngineLogger,
    createFilesystemProfileSource,
    getRecordsValidatorClass,
} from '@records-fhir/validator';
import type { ValidationIssue as EngineValidationIssue } from '@records-fhir/validation-types';

export interface ValidationIssue {
  severity: 'fatal' | 'error' | 'warning' | 'information';
  code: string;
  path?: string;
  message: string;
  aspect?: string;
}

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Resolve the bundled-profiles directory the engine should use.
 * Resolution order:
 *   1. RECORDS_BUNDLED_PROFILES_PATH env var (operator override)
 *   2. Installed `@records-fhir/bundled-profiles` package (`storage/profiles/bundled`)
 *   3. Ancestor workspace lookup for `packages/bundled-profiles/storage/profiles/bundled`,
 *      `server/storage/profiles/bundled`, or `packages/validator/storage/profiles/bundled`
 *      (works from both `cli/src/` and compiled `cli/dist/src/`).
 *
 * Returns null if no candidate exists; the engine will still work but
 * will only resolve profiles it can find via the package cache or
 * remote download.
 */
export function findBundledProfilesPath(startDir: string = here): string | null {
    if (process.env.RECORDS_BUNDLED_PROFILES_PATH) {
        return process.env.RECORDS_BUNDLED_PROFILES_PATH;
    }
    try {
        const req = createRequire(import.meta.url);
        const pkgEntry = req.resolve('@records-fhir/bundled-profiles');
        const pkgBundled = resolve(dirname(pkgEntry), 'storage/profiles/bundled');
        if (existsSync(pkgBundled)) return pkgBundled;
    } catch {
        // Optional package not installed in this environment; fall back to workspace lookup.
    }
    let current = resolve(startDir);
    for (let depth = 0; depth < 6; depth++) {
        const candidates = [
            resolve(current, 'packages/bundled-profiles/storage/profiles/bundled'),
            resolve(current, 'server/storage/profiles/bundled'),
            resolve(current, 'packages/validator/storage/profiles/bundled'),
        ];
        for (const candidate of candidates) {
            if (existsSync(candidate)) return candidate;
        }
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return null;
}

type EngineValidator = InstanceType<Awaited<ReturnType<typeof getRecordsValidatorClass>>>;
let validatorPromise: Promise<EngineValidator> | null = null;

async function createEngineValidator(): Promise<EngineValidator> {
    // Quiet the engine — the CLI's own output formatter is the user-facing
    // channel, so only warnings and errors are forwarded.
    setEngineLogger({
        debug: () => { /* drop */ },
        info: () => { /* drop */ },
        warn: (...args: unknown[]) => console.error('[engine]', ...args),
        error: (...args: unknown[]) => console.error('[engine]', ...args),
    });

    const bundledProfilesPath = findBundledProfilesPath();
    let userHome = '';
    try {
        userHome = homedir();
    } catch {
        userHome = process.env.HOME || '';
    }
    const fhirPackagesDir = userHome
        ? join(userHome, '.fhir', 'packages')
        : '/tmp/fhir-packages';
    const packageDirs: string[] = [];
    if (bundledProfilesPath) packageDirs.push(bundledProfilesPath);
    if (existsSync(fhirPackagesDir)) packageDirs.push(fhirPackagesDir);
    if (packageDirs.length > 0) setProfileSource(createFilesystemProfileSource({ packageDirs }));

    const RecordsValidator = await getRecordsValidatorClass();
    return new RecordsValidator({
        bundledProfilesPath: bundledProfilesPath ?? undefined,
        enableCaching: true,
        autoDownload: false,
        strictMode: false,
        timeout: 30000,
    });
}

async function getEngineValidator(): Promise<EngineValidator> {
    if (!validatorPromise) {
        const pending = createEngineValidator().catch((error) => {
            if (validatorPromise === pending) {
                validatorPromise = null;
            }
            throw error;
        });
        validatorPromise = pending;
    }
    return validatorPromise;
}

/**
 * Engine-backed validation entry point. Returns issues in the same
 * shape as `local-validator.ts` so the CLI's output formatter doesn't
 * need to branch.
 */
export async function validateStructureWithEngine(
    resource: Record<string, unknown>,
    fhirVersion: 'R4' | 'R5' | 'R6' = 'R4',
): Promise<ValidationIssue[]> {
    const v = await getEngineValidator();
    const issues: EngineValidationIssue[] = await v.validateStructure(resource, fhirVersion);
    return issues.map((i) => ({
        severity: normalizeSeverity(i.severity),
        code: i.code ?? 'unknown',
        message: i.message,
        path: i.path,
        aspect: i.aspect,
    }));
}

export async function validateWithEngine(
    resource: Record<string, unknown>,
    profileUrl?: string,
    fhirVersion: 'R4' | 'R5' | 'R6' = 'R4',
): Promise<ValidationIssue[]> {
    const v = await getEngineValidator();
    const issues: EngineValidationIssue[] = await v.validate(resource, profileUrl, fhirVersion);
    return issues.map((i) => ({
        severity: normalizeSeverity(i.severity),
        code: i.code ?? 'unknown',
        message: i.message,
        path: i.path,
        aspect: i.aspect,
    }));
}

function normalizeSeverity(s: string): 'error' | 'warning' | 'information' {
    if (s === 'error' || s === 'fatal') return 'error';
    if (s === 'warning') return 'warning';
    return 'information';
}
