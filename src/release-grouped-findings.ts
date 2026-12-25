import { createHash } from 'node:crypto';
import type { RecordsClient } from './client.js';
import { CLIError } from './errors.js';
import { correctionRecord, parseCorrectionFindingExport } from './correction-export-input.js';

export async function downloadGroupedRunFindings(
  client: Pick<RecordsClient, 'getBinary'>,
  runId: number,
  output: string,
  includeResourceIds: boolean,
  write: (path: string, buffer: Buffer) => void,
  scope: { serverId: number; completed: boolean },
) {
  const query = new URLSearchParams({ runId: String(runId), serverId: String(scope.serverId), redactIds: String(!includeResourceIds) });
  const downloaded = await client.getBinary(`/api/validation/results/issues/export?${query}`);
  try {
    const payload: unknown = JSON.parse(downloaded.buffer.toString('utf8'));
    const source = correctionRecord(payload), filters = correctionRecord(source.filters), meta = correctionRecord(source.meta);
    const matchesId = (value: unknown, expected: number) => value === expected || value === `redacted:${createHash('sha256').update(String(expected)).digest('hex').slice(0, 16)}`;
    if (!matchesId(filters.runId, runId) || !matchesId(filters.serverId, scope.serverId)) throw new Error('Unexpected grouped scope');
    const restored = { ...source, filters: { ...filters, runId, serverId: scope.serverId },
      meta: { ...meta, scopeIdsRestoredFromRequest: true, downloadSha256: createHash('sha256').update(downloaded.buffer).digest('hex') } };
    const parsed = parseCorrectionFindingExport(restored);
    if (parsed.format !== 'issue-groups' || parsed.runId !== runId
      || meta.aggregation !== 'issue-groups' || meta.redacted !== !includeResourceIds || parsed.unknownIdentities > 0) {
      throw new Error('Unexpected grouped finding scope or coverage');
    }
    const artifact = Buffer.from(JSON.stringify(restored, null, 2) + '\n');
    write(output, artifact);
    return { output, bytes: artifact.length, mode: 'grouped' as const, exportComplete: parsed.complete, partialRun: !scope.completed };
  } catch {
    throw CLIError.serverError('Grouped findings export does not match the requested run, server, identities or coverage.');
  }
}
