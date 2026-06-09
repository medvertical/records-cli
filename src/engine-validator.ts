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
import { dirname, resolve, join } from 'path';
import { existsSync } from 'fs';
import {
    setProfileSource,
    setEngineLogger,
    createFilesystemProfileSource,
    getRecordsValidatorClass,
} from '@records-fhir/validator';
import type { ValidationIssue } from './local-validator.js';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Resolve the bundled-profiles directory the engine should use.
 * Resolution order:
 *   1. RECORDS_BUNDLED_PROFILES_PATH env var (operator override)
 *   2. <cli>/../server/storage/profiles/bundled (monorepo dev)
 *   3. <cli>/../packages/validator/storage/profiles/bundled (npm-package layout)
 *
 * Returns null if no candidate exists; the engine will still work but
 * will only resolve profiles it can find via the package cache or
 * remote download.
 */
function findBundledProfilesPath(): string | null {
    if (process.env.RECORDS_BUNDLED_PROFILES_PATH) {
        return process.env.RECORDS_BUNDLED_PROFILES_PATH;
    }
    const candidates = [
        resolve(here, '../../server/storage/profiles/bundled'),
        resolve(here, '../../packages/validator/storage/profiles/bundled'),
    ];
    for (const c of candidates) {
        if (existsSync(c)) return c;
    }
    return null;
}

let validatorPromise: Promise<unknown> | null = null;

async function getEngineValidator(): Promise<{
    validate: (resource: any, profileUrl?: string) => Promise<unknown>;
}> {
    if (!validatorPromise) {
        validatorPromise = (async () => {
            // Quiet the engine — the CLI's own output formatter is the
            // user-facing channel, so we route engine logs to stderr at
            // info+ severity and drop debug noise.
            setEngineLogger({
                debug: () => { /* drop */ },
                info: () => { /* drop */ },
                warn: (...args: unknown[]) => console.error('[engine]', ...args),
                error: (...args: unknown[]) => console.error('[engine]', ...args),
            });

            const bundledProfilesPath = findBundledProfilesPath();
            const fhirPackagesDir = process.env.HOME
                ? join(process.env.HOME, '.fhir', 'packages')
                : '/tmp/fhir-packages';

            const packageDirs: string[] = [];
            if (bundledProfilesPath) packageDirs.push(bundledProfilesPath);
            if (existsSync(fhirPackagesDir)) packageDirs.push(fhirPackagesDir);

            if (packageDirs.length > 0) {
                setProfileSource(createFilesystemProfileSource({ packageDirs }));
            }

            const RecordsValidator = await getRecordsValidatorClass();
            const v = new RecordsValidator({
                bundledProfilesPath: bundledProfilesPath ?? undefined,
                enableCaching: true,
                autoDownload: false,
                strictMode: false,
                timeout: 30000,
            });
            return v;
        })();
    }
    return validatorPromise as Promise<{
        validate: (resource: any, profileUrl?: string) => Promise<unknown>;
    }>;
}

/**
 * Engine-backed validation entry point. Returns issues in the same
 * shape as `local-validator.ts` so the CLI's output formatter doesn't
 * need to branch.
 */
export async function validateWithEngine(
    resource: Record<string, unknown>,
    profileUrl?: string,
): Promise<ValidationIssue[]> {
    const v = await getEngineValidator();
    const result = (await v.validate(resource, profileUrl)) as {
        issues?: Array<{
            severity: string;
            code?: string;
            message: string;
            path?: string;
            aspect?: string;
        }>;
    };

    const issues = result.issues ?? [];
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
