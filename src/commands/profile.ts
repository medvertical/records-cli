import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { ProfilePackage } from '../types.js';

/**
 * Installed-endpoint row shape (richer than local-cache). We only destructure
 * the fields we actually use, so the backend can extend the schema without
 * breaking the CLI.
 */
interface InstalledPackageRow {
  packageId: string;
  version: string;
  name?: string;
  title?: string;
  profileCount?: number;
  status?: string;
  isActive?: boolean;
  fhirVersion?: string;
}

export function registerProfileCommand(program: Command): void {
  const profile = program
    .command('profile')
    .description('FHIR profile / IG package management');

  profile
    .command('list')
    .description('List installed FHIR profiles / IG packages')
    .option('--server-id <id>', 'Reserved — packages are globally shared today; accepted for forward-compat', parseInt)
    .option('--active-only', 'Show only packages currently marked active')
    .action(async (opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        // PRD §5.3 — `--active-only` requires the DB-backed `installed`
        // endpoint (local-cache is a filesystem scan with no active flag).
        // When neither flag is set we keep the original behaviour (local
        // cache scan) for backward compatibility with existing callers.
        let packages: Array<ProfilePackage & { isActive?: boolean }> = [];

        if (opts.activeOnly) {
          const installed = await client.get<InstalledPackageRow[]>('/api/profiles/installed');
          packages = (installed ?? [])
            .filter(p => p.isActive === true)
            .map(p => ({
              packageId: p.packageId,
              version: p.version,
              name: p.name ?? p.title,
              profiles: p.profileCount,
              isActive: true,
            }));
        } else {
          const cachePackages = await client.get<ProfilePackage[]>('/api/profiles/local-cache');
          packages = cachePackages ?? [];
        }

        if (options.json) {
          out.printResult({
            success: true,
            packages,
            filters: {
              serverId: opts.serverId ?? null,
              activeOnly: Boolean(opts.activeOnly),
            },
          });
          process.exit(ExitCode.PASS);
        }

        if (!packages || packages.length === 0) {
          out.printHuman(opts.activeOnly ? 'No active FHIR packages.' : 'No FHIR packages installed.');
          process.exit(ExitCode.PASS);
        }

        out.printHuman('');
        out.printHuman(opts.activeOnly ? 'Active FHIR Packages' : 'Installed FHIR Packages');
        out.printDivider(60);

        const headers = opts.activeOnly
          ? ['Package ID', 'Version', 'Profiles', 'Active']
          : ['Package ID', 'Version', 'Profiles'];
        const rows = packages.map(p => {
          const base = [p.packageId, p.version, String(p.profiles ?? '-')];
          return opts.activeOnly ? [...base, p.isActive ? 'yes' : 'no'] : base;
        });

        out.printTable(headers, rows);
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  profile
    .command('install')
    .description('Install a FHIR IG package for validation')
    .argument('<package>', 'Package ID (e.g., de.basisprofil.r4)')
    // PRD §5.3 spells this `--version`. The subcommand doesn't call
    // `.version()` so Commander does not attach its built-in version flag
    // here, and the parent's built-in `-V/--version` is a separate option
    // that only fires when passed before the `profile install` argument.
    // `--pkg-version` is kept as a hidden alias for backward compatibility
    // with earlier CLI releases.
    .option('--version <version>', 'Package version (default: latest)')
    .option('--pkg-version <version>', 'Alias for --version (deprecated)')
    .option('--activate', 'Activate immediately after install')
    .action(async (packageArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const body: Record<string, unknown> = {
          packageId: packageArg,
        };
        const pkgVersion = opts.version ?? opts.pkgVersion;
        if (pkgVersion) body.version = pkgVersion;
        if (opts.activate) body.activate = true;

        const result = await client.post<{ success: boolean; package?: ProfilePackage; message?: string }>('/api/profiles/install', body);

        if (options.json) {
          out.printResult(result);
          process.exit(ExitCode.PASS);
        }

        out.printStatus('\u2705', `Package installed: ${packageArg}`);
        if (result.package) {
          out.printKeyValue([
            ['Version', result.package.version],
            ['Profiles', result.package.profiles],
          ]);
        }
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
