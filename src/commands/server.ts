import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import type { ServersResponse, Server, ConnectivityStatusResponse } from '../types.js';

export function registerServerCommand(program: Command): void {
  const server = program
    .command('server')
    .description('FHIR server management');

  server
    .command('list')
    .description('List connected FHIR servers')
    .action(async (_opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const result = await client.get<ServersResponse>('/api/servers');

        if (options.json) {
          out.printResult(result);
          process.exit(ExitCode.PASS);
        }

        if (!result.servers || result.servers.length === 0) {
          out.printHuman('No FHIR servers configured.');
          process.exit(ExitCode.PASS);
        }

        out.printHuman('');
        out.printHuman('FHIR Servers');
        out.printDivider(60);

        const headers = ['ID', 'Name', 'URL', 'FHIR', 'Active'];
        const rows = result.servers.map(s => [
          String(s.id),
          s.name,
          s.url,
          s.fhirVersion ?? '-',
          s.isActive ? '\u2705' : '',
        ]);

        out.printTable(headers, rows);
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  server
    .command('add')
    .description('Add a new FHIR server connection')
    .argument('<url>', 'FHIR server base URL')
    .option('--name <name>', 'Display name for the server')
    .option('--auth-type <type>', 'Authentication type (none/basic/bearer/smart)')
    .option('--auth-token <token>', 'Authentication credential')
    .option('--slow-server', 'Enable slow server mode for high-latency servers')
    .action(async (urlArg, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const body: Record<string, unknown> = {
          url: urlArg,
          name: opts.name ?? urlArg,
        };
        if (opts.authType) body.authType = opts.authType;
        if (opts.authToken) body.token = opts.authToken;

        const result = await client.post<Server>('/api/servers', body);

        if (options.json) {
          out.printResult({ success: true, server: result });
          process.exit(ExitCode.PASS);
        }

        out.printStatus('\u2705', `Server added: ${result.name} (ID: ${result.id})`);
        out.printKeyValue([
          ['URL', result.url],
          ['FHIR Version', result.fhirVersion ?? 'detecting...'],
        ]);
        out.printHuman('');
        process.exit(ExitCode.PASS);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });

  server
    .command('status')
    .description('Check FHIR server connectivity and health')
    .argument('[server-id]', 'Server ID', parseInt)
    .action(async (serverIdArg, _opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const result = await client.get<ConnectivityStatusResponse>('/api/validation/connectivity/status');

        if (options.json) {
          out.printResult(result);
          process.exit(ExitCode.PASS);
        }

        const isHealthy = result.mode === 'online';
        const emoji = isHealthy ? '\u2705' : '\u274C';
        out.printHuman('');
        out.printStatus(emoji, `Connectivity: ${result.mode}`);
        out.printDivider(40);
        out.printKeyValue([
          ['Healthy Servers', `${result.healthyServers}/${result.totalServers}`],
        ]);

        if (result.servers) {
          out.printHuman('');
          for (const s of result.servers) {
            const sEmoji = s.status === 'healthy' ? '\u2705' : '\u274C';
            const rt = s.responseTime ? ` (${s.responseTime}ms)` : '';
            out.printHuman(`  ${sEmoji} ${s.name}: ${s.status}${rt}`);
          }
        }

        out.printHuman('');
        process.exit(isHealthy ? ExitCode.PASS : ExitCode.ERROR);
      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}
