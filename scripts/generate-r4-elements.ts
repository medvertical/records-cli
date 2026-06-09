/**
 * Reads all R4 StructureDefinitions from the bundled package and produces
 * a compact JSON schema file for CLI local validation.
 *
 * Output: cli/src/data/fhir-r4-elements.json
 *
 * Usage: npx tsx cli/scripts/generate-r4-elements.ts
 */
import { readFileSync, readdirSync, writeFileSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PACKAGE_DIR = resolve(
  __dirname,
  '../../server/storage/profiles/bundled/hl7.fhir.r4.core#4.0.1/package',
);
const OUTPUT_PATH = resolve(__dirname, '../src/data/fhir-r4-elements.json');

// ── Types for the compact schema ────────────────────────────────────────

interface ElementDef {
  min: number;
  max: string;
  types: string[];
  children?: Record<string, ElementDef>;
}

interface CompactSchema {
  fhirVersion: string;
  generatedAt: string;
  /** Fields inherited by every DomainResource (id, meta, text, …) */
  baseElements: Record<string, ElementDef>;
  /** Per-resource-type elements (only own fields, not base) */
  resources: Record<string, Record<string, ElementDef>>;
  /** FHIR primitive type names for type-checking */
  primitiveTypes: string[];
}

// ── Helpers ─────────────────────────────────────────────────────────────

const PRIMITIVE_TYPES = [
  'boolean', 'integer', 'string', 'decimal', 'uri', 'url', 'canonical',
  'base64Binary', 'instant', 'date', 'dateTime', 'time', 'code', 'oid',
  'id', 'markdown', 'unsignedInt', 'positiveInt', 'uuid', 'xhtml',
];

/** Fields inherited from Resource / DomainResource — shared by all */
const BASE_FIELD_NAMES = new Set([
  'id', 'meta', 'implicitRules', 'language',
  'text', 'contained', 'extension', 'modifierExtension',
]);

/**
 * Extract types from an element definition, normalising FHIRPath System types
 * (e.g. `http://hl7.org/fhirpath/System.String` → `string`).
 */
function extractTypes(element: any): string[] {
  if (!element.type || !Array.isArray(element.type)) return [];
  return element.type.map((t: any) => {
    let code: string = t.code;
    if (code.startsWith('http://hl7.org/fhirpath/System.')) {
      code = code.replace('http://hl7.org/fhirpath/System.', '').toLowerCase();
      if (code === 'string') return 'string';
      return code;
    }
    return code;
  });
}

function buildElementDef(el: any): ElementDef {
  return {
    min: el.min ?? 0,
    max: el.max ?? '1',
    types: extractTypes(el),
  };
}

// ── Extraction ──────────────────────────────────────────────────────────

function extractBaseElements(): Record<string, ElementDef> {
  const baseElements: Record<string, ElementDef> = {};
  const domainResFile = join(PACKAGE_DIR, 'StructureDefinition-DomainResource.json');
  const resourceFile = join(PACKAGE_DIR, 'StructureDefinition-Resource.json');

  for (const baseFile of [resourceFile, domainResFile]) {
    try {
      const sd = JSON.parse(readFileSync(baseFile, 'utf-8'));
      const elements = sd.snapshot?.element ?? [];
      const typeName = sd.type as string;

      for (const el of elements) {
        const parts = (el.path as string).split('.');
        if (parts.length === 2 && parts[0] === typeName) {
          baseElements[parts[1]] = buildElementDef(el);
        }
      }
    } catch { /* skip if not found */ }
  }
  return baseElements;
}

function extractResourceType(sd: any): Record<string, ElementDef> | null {
  if (sd.kind !== 'resource' || sd.abstract || sd.derivation !== 'specialization') return null;

  const resourceType = sd.type as string;
  const elements = sd.snapshot?.element ?? [];
  const resourceElements: Record<string, ElementDef> = {};
  const backboneChildren: Record<string, Record<string, ElementDef>> = {};

  for (const el of elements) {
    const parts = (el.path as string).split('.');
    if (parts[0] !== resourceType) continue;

    if (parts.length === 2) {
      if (!BASE_FIELD_NAMES.has(parts[1])) {
        resourceElements[parts[1]] = buildElementDef(el);
      }
    } else if (parts.length === 3) {
      if (!['id', 'extension', 'modifierExtension'].includes(parts[2])) {
        (backboneChildren[parts[1]] ??= {})[parts[2]] = buildElementDef(el);
      }
    }
  }

  for (const [parent, children] of Object.entries(backboneChildren)) {
    if (resourceElements[parent]) resourceElements[parent].children = children;
  }
  return resourceElements;
}

// ── Main ────────────────────────────────────────────────────────────────

function main(): void {
  const files = readdirSync(PACKAGE_DIR).filter(
    f => f.startsWith('StructureDefinition-') && f.endsWith('.json'),
  );

  const baseElements = extractBaseElements();
  const resources: CompactSchema['resources'] = {};

  for (const file of files) {
    try {
      const sd = JSON.parse(readFileSync(join(PACKAGE_DIR, file), 'utf-8'));
      const els = extractResourceType(sd);
      if (els) resources[sd.type as string] = els;
    } catch { continue; }
  }

  const sorted: CompactSchema['resources'] = {};
  for (const key of Object.keys(resources).sort()) sorted[key] = resources[key];

  const schema: CompactSchema = {
    fhirVersion: '4.0.1',
    generatedAt: new Date().toISOString().slice(0, 10),
    baseElements,
    resources: sorted,
    primitiveTypes: PRIMITIVE_TYPES,
  };

  const json = JSON.stringify(schema, null, 2);
  writeFileSync(OUTPUT_PATH, json + '\n', 'utf-8');

  const count = Object.keys(sorted).length;
  const els = Object.values(sorted).reduce((s, r) => s + Object.keys(r).length, 0);
  console.log(`Generated ${OUTPUT_PATH}`);
  console.log(`  ${count} resource types, ${els} elements, ${Math.round(Buffer.byteLength(json) / 1024)} KB`);
}

main();
