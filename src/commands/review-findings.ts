import type { Command } from 'commander';
import { correctionRecord, readCorrectionArtifact } from '../correction-export-input.js';
import { prepareFindingReview, renderFindingReviewMarkdown } from '../finding-review.js';
import { localPacketPath, saveLocalPacket } from '../local-packet.js';
import { resolveOptions } from '../config.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';

export function registerReviewFindingsCommand(program: Command): void {
  program.command('review-findings').description('Bind an explicit complete metadata review to findings and supplied evidence')
    .requiredOption('--findings <path>', 'Complete run-scoped finding export')
    .requiredOption('--evidence <path>', 'Evidence report for the same run')
    .requiredOption('--decisions <path>', 'Explicit operator classifications bound to both input hashes')
    .option('--proof <paths...>', 'Supporting JSON evidence artifacts (content hashes are bound)')
    .requiredOption('--output <prefix>', 'Unused output prefix for .json and .md files')
    .action((value: unknown, cmd: Command) => {
      const out = new OutputFormatter(resolveOptions(cmd.optsWithGlobals()));
      try {
        const options = correctionRecord(value);
        const proofPaths = options.proof ?? [];
        if (!Array.isArray(proofPaths) || proofPaths.length > 32) throw new Error('Expected at most 32 proof artifacts');
        const review = prepareFindingReview({ findings: readCorrectionArtifact(localPacketPath(options.findings)),
          evidence: readCorrectionArtifact(localPacketPath(options.evidence)),
          decisions: readCorrectionArtifact(localPacketPath(options.decisions)),
          proofs: proofPaths.map(path => readCorrectionArtifact(localPacketPath(path))) });
        const prefix = localPacketPath(options.output);
        saveLocalPacket(prefix, JSON.stringify(review, null, 2) + '\n', renderFindingReviewMarkdown(review));
        process.exitCode = ExitCode.WARN;
        out.printResult({ success: true, exitCode: process.exitCode, sourceRunId: review.sourceRunId,
          reviewDigest: review.reviewDigest, coverage: review.coverage, jsonOutput: `${prefix}.json`, markdownOutput: `${prefix}.md` });
      } catch (error) { process.exitCode = out.printError(error); }
    });
}
