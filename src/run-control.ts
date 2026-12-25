import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { RecordsClient } from './client.js';

interface RunScope { id: number; serverId: number; environment: string | null; jobId: string }
interface RunObservation extends RunScope {
  lifecycleStatus: string; queueAttempt: number; stateData: Record<string, unknown>;
  queueLeaseOwner: unknown; queueLeaseExpiresAt: unknown;
}
export interface RunDrainReceipt extends RunScope {
  schemaVersion: 1; queueAttempt: number; stopRequested: boolean; lifecycleStatus: string;
  workerClosed: true; leaseReleased: true; progressStable: true; observedAt: string;
  observationSha256: string; source: 'records-postgres-execution-drain-v1';
}
const terminal = new Set(['completed', 'failed', 'stopped']);
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected run control metadata');
  return value as Record<string, unknown>;
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** No global stop, guessed run identity, lease-expiry inference or timeout-as-cleanup. */
export function createRunLifecycleController(client: Pick<RecordsClient, 'get' | 'post'>,
  options: { serverId: number; environment?: string; timeoutMs?: number; pollMs?: number },
  clock: { now?: () => number; sleep?: (milliseconds: number) => Promise<void> } = {}) {
  const timeout = options.timeoutMs ?? 60_000, poll = options.pollMs ?? 1000;
  if (!Number.isSafeInteger(options.serverId) || options.serverId < 1 || options.serverId > 2_147_483_647
    || !Number.isSafeInteger(timeout) || timeout < 1000 || timeout > 300_000
    || !Number.isSafeInteger(poll) || poll < 1 || poll > 5000) throw new Error('Invalid bounded lifecycle scope');
  let owned: RunScope | undefined, attempt: number | undefined, receipt: RunDrainReceipt | undefined;
  const now = clock.now ?? Date.now, sleep = clock.sleep ?? (ms => delay(ms));
  function bind(value: unknown) {
    const run = object(value);
    if (!Number.isSafeInteger(run.id) || Number(run.id) < 1 || Number(run.id) > 2_147_483_647
      || run.serverId !== options.serverId || typeof run.jobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(run.jobId)
      || !(run.environment === null || typeof run.environment === 'string')
      || (options.environment !== undefined && run.environment !== options.environment)) throw new Error('Unconfirmed run control scope');
    const scope = { id: Number(run.id), serverId: options.serverId, environment: run.environment, jobId: run.jobId };
    if (owned && JSON.stringify(owned) !== JSON.stringify(scope)) throw new Error('Run control scope changed');
    owned = scope;
  }
  async function observe(): Promise<RunObservation> {
    if (!owned) throw new Error('No confirmed owned run');
    const run = object(object(await client.get<unknown>(`/api/validation/runs/${owned.id}`)).run);
    bind(run);
    if (typeof run.lifecycleStatus !== 'string' || !Number.isSafeInteger(run.queueAttempt) || Number(run.queueAttempt) < 0
      || !Object.hasOwn(run, 'queueLeaseOwner') || !Object.hasOwn(run, 'queueLeaseExpiresAt')) throw new Error('Missing execution ownership metadata');
    const nextAttempt = Number(run.queueAttempt);
    if (attempt !== undefined && nextAttempt !== attempt) throw new Error('Run execution attempt changed');
    if (nextAttempt > 0) attempt = nextAttempt;
    return { ...owned!, lifecycleStatus: run.lifecycleStatus, queueAttempt: nextAttempt,
      stateData: object(run.stateData), queueLeaseOwner: run.queueLeaseOwner, queueLeaseExpiresAt: run.queueLeaseExpiresAt };
  }
  function drained(run: RunObservation): boolean {
    if (!terminal.has(run.lifecycleStatus) || run.queueLeaseOwner !== null || run.queueLeaseExpiresAt !== null || !run.queueAttempt) return false;
    const proof = run.stateData.executionDrain;
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return false;
    const p = proof as Record<string, unknown>;
    return p.schemaVersion === 1 && p.runId === run.id && p.serverId === run.serverId && p.jobId === run.jobId
      && p.queueAttempt === run.queueAttempt && p.workerClosed === true && typeof p.observedAt === 'string' && Number.isFinite(Date.parse(p.observedAt));
  }
  async function settle(stopRequested: boolean): Promise<RunDrainReceipt> {
    if (receipt) return receipt;
    const deadline = now() + timeout;
    let run = await observe(), previous: string | undefined;
    if (stopRequested && !terminal.has(run.lifecycleStatus)) {
      const result = object(await client.post<unknown>('/api/validation/bulk/stop', { serverId: run.serverId, runId: run.id }));
      if (result.error) throw new Error('Scoped run stop was rejected');
    }
    while (now() < deadline) {
      const digest = hash({ scope: owned, attempt: run.queueAttempt, lifecycle: run.lifecycleStatus, state: run.stateData });
      if (drained(run) && previous === digest) {
        receipt = { ...owned!, schemaVersion: 1, queueAttempt: run.queueAttempt, stopRequested,
          lifecycleStatus: run.lifecycleStatus, workerClosed: true, leaseReleased: true, progressStable: true,
          observedAt: new Date(now()).toISOString(), observationSha256: digest, source: 'records-postgres-execution-drain-v1' };
        return receipt;
      }
      previous = drained(run) ? digest : undefined;
      await sleep(Math.min(poll, Math.max(0, deadline - now())));
      if (now() >= deadline) break;
      run = await observe();
    }
    throw new Error('Run worker drain or stable terminal state was not confirmed; cleanup remains blocked');
  }
  return { bind, settle, receipt: () => receipt, hasOwnedRun: () => owned !== undefined };
}
export type RunLifecycleController = ReturnType<typeof createRunLifecycleController>;
