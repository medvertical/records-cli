import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { CLIError } from '../errors.js';

function collectDirectoryJsonFiles(directory: string): string[] {
  const files: string[] = [];
  const entries = readdirSync(directory, { withFileTypes: true })
    .sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const entryPath = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectDirectoryJsonFiles(entryPath));
    else if (entry.isFile() && extname(entry.name).toLowerCase() === '.json') files.push(entryPath);
  }
  return files;
}

export function collectJsonFiles(inputPath: string): string[] {
  const resolvedPath = resolve(inputPath);
  if (!existsSync(resolvedPath)) throw CLIError.invalidInput(`Path not found: ${inputPath}`);
  const stat = statSync(resolvedPath);
  if (stat.isFile()) return [resolvedPath];
  if (stat.isDirectory()) return collectDirectoryJsonFiles(resolvedPath);
  throw CLIError.invalidInput(`Path is not a regular file or directory: ${inputPath}`);
}

const MAX_FHIR_JSON_DEPTH = 200;
const MAX_FHIR_JSON_NODES = 1_000_000;

function assertJsonStructureBounds(root: unknown): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (!current.value || typeof current.value !== 'object') continue;
    nodes += 1;
    if (nodes > MAX_FHIR_JSON_NODES) throw new RangeError('FHIR JSON input exceeded node limit');
    if (current.depth > MAX_FHIR_JSON_DEPTH) throw new RangeError('FHIR JSON input exceeded depth limit');
    const children = Array.isArray(current.value) ? current.value : Object.values(current.value);
    for (const child of children) {
      if (child && typeof child === 'object') {
        stack.push({ value: child, depth: current.depth + 1 });
      }
    }
  }
}

export function parseFhirResource(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // V8 SyntaxError messages include raw excerpts of clinical JSON; omit them.
    throw new SyntaxError('Malformed JSON syntax');
  }
  assertJsonStructureBounds(parsed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new TypeError('FHIR resources must be represented by a JSON object');
  }
  return parsed as Record<string, unknown>;
}
