import { sha256 } from './files.js';

export interface GeneratedProjectResource { output: string; bytesSha256: string; resource: Record<string, unknown> }
export interface GeneratedProjectLease {
  readonly outputs: ReadonlyArray<Readonly<{ output: string; bytesSha256: string; serializedSha256: string; bytes: number }>>;
  read(output: string): Record<string, unknown>;
}
export type GeneratedProjectConsumer = (lease: GeneratedProjectLease, signal: AbortSignal) => Promise<void>;

/** Consumers own any external effects; the lease expires before project scratch cleanup. */
export async function withGeneratedProjectLease(resources: GeneratedProjectResource[], consume: GeneratedProjectConsumer, signal: AbortSignal) {
  const buffers = new Map<string, Buffer>();
  let active = true, total = 0;
  try {
    signal.throwIfAborted();
    for (const item of resources) {
      if (buffers.has(item.output) || !/^[A-Z][A-Za-z]+-[A-Za-z0-9.-]{1,64}\.json$/.test(item.output)
        || !/^[a-f0-9]{64}$/.test(item.bytesSha256)) throw new Error('Invalid generated resource handoff');
      const bytes = Buffer.from(JSON.stringify(item.resource));
      total += bytes.length;
      if (bytes.length > 8 * 1024 * 1024 || total > 24 * 1024 * 1024 || buffers.size >= 64) {
        bytes.fill(0); throw new Error('Generated resource handoff exceeds its memory bound');
      }
      buffers.set(item.output, bytes);
    }
    const outputs = Object.freeze(resources.map(item => {
      const bytes = buffers.get(item.output)!;
      return Object.freeze({ output: item.output, bytesSha256: item.bytesSha256, serializedSha256: sha256(bytes), bytes: bytes.length });
    }));
    const lease: GeneratedProjectLease = Object.freeze({ outputs, read: (output: string) => {
      signal.throwIfAborted();
      if (!active) throw new Error('Generated resource lease expired');
      const bytes = buffers.get(output);
      if (!bytes) throw new Error('Unknown generated resource');
      return JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
    } });
    await consume(lease, signal);
    signal.throwIfAborted();
    return { outputs, consumerCompleted: true as const, externalEffects: 'caller-owned-unverified' as const };
  } finally {
    active = false;
    for (const bytes of buffers.values()) bytes.fill(0);
    buffers.clear();
  }
}
