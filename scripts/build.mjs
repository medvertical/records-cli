import { execFileSync } from 'node:child_process';
import { chmodSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// TypeScript leaves removed source files behind; a packed CLI must contain one implementation.
rmSync(resolve(root, 'dist'), { recursive: true, force: true });
execFileSync(process.execPath, [resolve(root, '../scripts/run-typescript-native.mjs')], { cwd: root, stdio: 'inherit' });
chmodSync(resolve(root, 'dist/bin/records.js'), 0o755);
