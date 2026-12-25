import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function cliVersion(): string {
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      const metadata: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      if (metadata && typeof metadata === 'object' && 'name' in metadata && metadata.name === '@records-fhir/cli'
        && 'version' in metadata && typeof metadata.version === 'string') return metadata.version;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error('Records CLI package metadata is missing');
    directory = parent;
  }
}
