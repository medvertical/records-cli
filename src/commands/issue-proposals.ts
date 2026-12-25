import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import { correctionRecord, readCorrectionArtifact } from '../correction-export-input.js';
import { prepareIssueAnalysis, type IssueAnalysisInputs } from '../issue-analysis.js';
import { buildIssueProposals } from '../issue-proposals.js';
import { renderIssueAnalysisMarkdown, renderIssueProposalsMarkdown } from '../issue-proposal-markdown.js';
import { localPacketPath, saveLocalPacket } from '../local-packet.js';

function addInputOptions(command: Command): Command {
  return command.requiredOption('--findings <path>', 'Complete run-scoped findings export JSON')
    .option('--evidence <path>', 'Run evidence report with reproducibility contract')
    .option('--manifest <path>', 'Confirmed existing issue/finding assignments for this run')
    .option('--catalog <path>', 'Dated existing issue catalog with candidate source hints')
    .requiredOption('--output <prefix>', 'Unused output prefix for .json and .md files');
}

function inputs(options: Record<string, unknown>): IssueAnalysisInputs {
  return {
    findings: readCorrectionArtifact(localPacketPath(options.findings)),
    ...(options.evidence ? { evidence: readCorrectionArtifact(localPacketPath(options.evidence)) } : {}),
    ...(options.manifest ? { manifest: readCorrectionArtifact(localPacketPath(options.manifest), 1_048_576) } : {}),
    ...(options.catalog ? { catalog: readCorrectionArtifact(localPacketPath(options.catalog), 1_048_576) } : {}),
  };
}

export function registerIssueProposalCommands(program: Command): void {
  addInputOptions(program.command('prepare-issue-analysis')
    .description('Prepare bounded metadata and a response contract for offline issue analysis'))
    .action((value: unknown, cmd: Command) => {
      const out = new OutputFormatter(resolveOptions(cmd.optsWithGlobals()));
      try {
        const options = correctionRecord(value), analysis = prepareIssueAnalysis(inputs(options));
        const prefix = localPacketPath(options.output);
        saveLocalPacket(prefix, JSON.stringify(analysis, null, 2) + '\n', renderIssueAnalysisMarkdown(analysis));
        process.exitCode = analysis.coverage.runComplete === true && !analysis.basis.missing.length ? ExitCode.PASS : ExitCode.WARN;
        out.printResult({ success: true, exitCode: process.exitCode, analysisDigest: analysis.analysisDigest,
          sourceRunId: analysis.sourceRunId, findingGroups: analysis.coverage.findingGroups,
          jsonOutput: `${prefix}.json`, markdownOutput: `${prefix}.md` });
      } catch (error) { process.exitCode = out.printError(error); }
    });

  addInputOptions(program.command('export-issue-proposals')
    .description('Validate an offline response against original inputs and export drafts for human review'))
    .requiredOption('--response <path>', 'Operator-supplied proposal response JSON bound to the analysis digest')
    .action((value: unknown, cmd: Command) => {
      const out = new OutputFormatter(resolveOptions(cmd.optsWithGlobals()));
      try {
        const options = correctionRecord(value), analysis = prepareIssueAnalysis(inputs(options));
        const packet = buildIssueProposals(analysis, readCorrectionArtifact(localPacketPath(options.response), 4_194_304));
        const prefix = localPacketPath(options.output);
        saveLocalPacket(prefix, JSON.stringify(packet, null, 2) + '\n', renderIssueProposalsMarkdown(packet));
        process.exitCode = ExitCode.WARN;
        out.printResult({ success: true, exitCode: process.exitCode, sourceRunId: packet.sourceRunId,
          proposals: packet.proposals.length, coverage: packet.coverage, humanReviewRequired: true,
          publicationAuthorized: false, jsonOutput: `${prefix}.json`, markdownOutput: `${prefix}.md` });
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
