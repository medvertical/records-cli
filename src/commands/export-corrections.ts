import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import { correctionRecord, readCorrectionArtifact } from '../correction-export-input.js';
import { buildCorrectionWorkOrders, renderCorrectionWorkOrdersMarkdown } from '../correction-work-order.js';

import { localPacketPath, saveLocalPacket } from '../local-packet.js';

export function registerExportCorrectionsCommand(program: Command): void {
  program.command('export-corrections')
    .description('Compose local JSON/Markdown correction work orders from existing finding artefacts')
    .requiredOption('--manifest <path>', 'Confirmed GitHub issue/finding manifest JSON')
    .requiredOption('--findings <path>', 'Run-scoped grouped or row-based findings export JSON')
    .requiredOption('--output <prefix>', 'New output prefix for .json and .md files')
    .option('--evidence <path>', 'Run evidence report JSON with reproducibility contract')
    .option('--context <path>', 'Optional dated history, candidate source hints and acceptance criteria')
    .action((commandOptions: unknown, cmd: Command) => {
      const out = new OutputFormatter(resolveOptions(cmd.optsWithGlobals()));
      try {
        const options = correctionRecord(commandOptions);
        const packet = buildCorrectionWorkOrders({
          manifest: readCorrectionArtifact(localPacketPath(options.manifest), 1_048_576),
          findings: readCorrectionArtifact(localPacketPath(options.findings)),
          ...(options.evidence ? { evidence: readCorrectionArtifact(localPacketPath(options.evidence)) } : {}),
          ...(options.context ? { context: readCorrectionArtifact(localPacketPath(options.context), 1_048_576) } : {}),
        });
        const prefix = localPacketPath(options.output);
        saveLocalPacket(prefix, JSON.stringify(packet, null, 2) + '\n', renderCorrectionWorkOrdersMarkdown(packet));
        const uncertain = packet.basis.missing.length > 0 || packet.coverage.runComplete !== true;
        const incomplete = !packet.coverage.exportComplete || packet.coverage.missingGroups > 0 || packet.coverage.unknownIdentities > 0;
        process.exitCode = incomplete ? ExitCode.ERROR : uncertain ? ExitCode.WARN : ExitCode.PASS;
        out.printResult({ success: !incomplete, exitCode: process.exitCode, sourceRunId: packet.sourceRunId,
          selectedGroups: packet.coverage.selectedGroups, missingGroups: packet.coverage.missingGroups,
          missingBasis: packet.basis.missing, jsonOutput: `${prefix}.json`, markdownOutput: `${prefix}.md` });
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
