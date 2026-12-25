import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter, exitAfterStdoutFlush } from '../output.js';
import { ExitCode } from '../types.js';
import type { HealthResponse, ReadinessResponse } from '../types.js';

export function registerStatusCommand(program: Command): void {
  program
    .command('status')
    .description('Check Records instance health and connectivity')
    .action(async (_opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const client = new RecordsClient(options);
      const out = new OutputFormatter(options);

      try {
        const [health, readiness] = await Promise.allSettled([
          client.get<HealthResponse>('/api/health'),
          client.get<ReadinessResponse>('/api/health/ready'),
        ]);

        const healthData = health.status === 'fulfilled' ? health.value : null;
        const readinessData = readiness.status === 'fulfilled' ? readiness.value : null;

        const isHealthy = healthData !== null && (readinessData?.status === 'ready' || readinessData?.status === 'ok');

        if (options.json) {
          out.printResult({
            status: isHealthy ? 'healthy' : 'unhealthy',
            apiUrl: options.apiUrl,
            version: healthData?.version ?? null,
            uptime: healthData?.uptime ?? null,
            checks: readinessData?.checks ?? null,
          });
        } else {
          const emoji = isHealthy ? '\u2705' : '\u274C';
          const statusText = isHealthy ? 'Healthy' : 'Unhealthy';
          out.printHuman('');
          out.printStatus(emoji, `Records Instance: ${statusText}`);
          out.printDivider(40);
          out.printKeyValue([
            ['API URL', options.apiUrl],
            ['Version', healthData?.version],
            ['Uptime', healthData?.uptime ? formatUptime(healthData.uptime) : undefined],
          ]);

          if (readinessData?.checks) {
            out.printHuman('');
            out.printHuman('  Components:');
            for (const [name, check] of Object.entries(readinessData.checks)) {
              const checkEmoji = check.status === 'healthy' || check.status === 'ok' ? '\u2705' : '\u274C';
              out.printHuman(`    ${checkEmoji} ${name}: ${check.status}`);
            }
          }
          out.printHuman('');
        }

        exitAfterStdoutFlush(isHealthy ? ExitCode.PASS : ExitCode.ERROR);
      } catch (error) {
        const exitCode = out.printError(error);
        exitAfterStdoutFlush(exitCode);
      }
    });
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
