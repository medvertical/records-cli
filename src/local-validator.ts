/**
 * Schema-based local FHIR R4 structural validator.
 *
 * Uses a compact schema generated from the official HL7 FHIR R4
 * StructureDefinitions (hl7.fhir.r4.core#4.0.1) to validate resources
 * without any network calls.
 *
 * Checks performed:
 *  1. resourceType exists and is a known R4 type
 *  2. All required fields (min >= 1) are present
 *  3. Unknown fields are flagged
 *  4. Cardinality: scalars vs arrays
 *  5. Primitive type checking (boolean, integer, string, etc.)
 *  6. Choice type expansion (e.g., value[x] → valueString)
 *  7. BackboneElement children (one level)
 */
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const r4Schema = require('./data/fhir-r4-elements.json') as R4Schema;

// ── Schema types ────────────────────────────────────────────────────────

interface ElementDef {
  min: number;
  max: string;
  types: string[];
  children?: Record<string, ElementDef>;
}

interface R4Schema {
  fhirVersion: string;
  baseElements: Record<string, ElementDef>;
  resources: Record<string, Record<string, ElementDef>>;
  primitiveTypes: string[];
}

export interface ValidationIssue {
  severity: 'error' | 'warning' | 'information';
  code: string;
  path?: string;
  message: string;
  aspect?: string;
}

// ── Helpers ─────────────────────────────────────────────────────────────

const PRIMITIVE_SET = new Set(r4Schema.primitiveTypes);

/** Capitalise first letter — used for choice type suffix (e.g., boolean → Boolean). */
function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** True when `code` is a FHIR primitive type (boolean, string, code, …). */
function isPrimitive(code: string): boolean {
  return PRIMITIVE_SET.has(code);
}

/**
 * Build a map of all valid JSON field names for a resource type, including
 * expanded choice-type variants. Returns `fieldName → ElementDef` plus a
 * reverse lookup `expandedName → baseName` for choice types.
 */
function buildFieldMap(
  resourceElements: Record<string, ElementDef>,
): { fields: Map<string, ElementDef>; choiceBase: Map<string, string> } {
  const fields = new Map<string, ElementDef>();
  const choiceBase = new Map<string, string>();

  // Base (DomainResource) elements
  for (const [name, def] of Object.entries(r4Schema.baseElements)) {
    fields.set(name, def);
  }

  // Resource-specific elements
  for (const [name, def] of Object.entries(resourceElements)) {
    if (name.endsWith('[x]')) {
      const baseName = name.slice(0, -3);
      for (const typeName of def.types) {
        const expanded = baseName + capitalize(typeName);
        fields.set(expanded, { ...def, types: [typeName] });
        choiceBase.set(expanded, name);
      }
    } else {
      fields.set(name, def);
    }
  }

  return { fields, choiceBase };
}

/** Expected JS typeof for FHIR primitive types. */
function expectedJsType(fhirType: string): string | null {
  switch (fhirType) {
    case 'boolean': return 'boolean';
    case 'integer': case 'unsignedInt': case 'positiveInt': case 'decimal':
      return 'number';
    case 'string': case 'code': case 'id': case 'markdown': case 'uri':
    case 'url': case 'canonical': case 'oid': case 'uuid': case 'base64Binary':
    case 'date': case 'dateTime': case 'instant': case 'time': case 'xhtml':
      return 'string';
    default:
      return null;
  }
}

// ── Required-field checks ───────────────────────────────────────────────

function checkRequiredFields(
  issues: ValidationIssue[], rt: string,
  resource: Record<string, unknown>,
  resourceDef: Record<string, ElementDef>,
  choiceBase: Map<string, string>,
): void {
  const choiceGroupsSeen = new Set<string>();
  for (const key of Object.keys(resource)) {
    const base = choiceBase.get(key);
    if (base) choiceGroupsSeen.add(base);
  }

  for (const [name, def] of Object.entries(resourceDef)) {
    if (def.min < 1) continue;
    if (name.endsWith('[x]')) {
      if (!choiceGroupsSeen.has(name)) {
        const baseName = name.slice(0, -3);
        issues.push({
          severity: 'error', code: 'required-field-missing', path: `${rt}.${baseName}[x]`,
          message: `Required choice field '${baseName}[x]' is missing (expected one of: ${def.types.map(t => baseName + capitalize(t)).join(', ')})`,
          aspect: 'structural',
        });
      }
    } else if (resource[name] === undefined) {
      issues.push({
        severity: 'error', code: 'required-field-missing', path: `${rt}.${name}`,
        message: `Required field '${name}' is missing`, aspect: 'structural',
      });
    }
  }
}

// ── Field-level type + cardinality checks ───────────────────────────────

function checkFieldTypes(
  issues: ValidationIssue[], rt: string,
  resource: Record<string, unknown>,
  fields: Map<string, ElementDef>,
): void {
  for (const [key, value] of Object.entries(resource)) {
    if (key === 'resourceType' || key.startsWith('_')) continue;
    const def = fields.get(key);
    if (!def) continue;

    if (def.max === '1' && Array.isArray(value)) {
      issues.push({
        severity: 'error', code: 'cardinality-error', path: `${rt}.${key}`,
        message: `'${key}' must be a single value, not an array (max cardinality: 1)`,
        aspect: 'structural',
      });
      continue;
    }

    checkPrimitiveType(issues, rt, key, value, def);
    checkComplexType(issues, rt, key, value, def);

    if (def.children) {
      const items = Array.isArray(value) ? value : [value];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const idx = Array.isArray(value) ? `[${i}]` : '';
        validateBackbone(issues, rt, key, idx, item as Record<string, unknown>, def.children);
      }
    }
  }
}

function checkPrimitiveType(
  issues: ValidationIssue[], rt: string, key: string,
  value: unknown, def: ElementDef,
): void {
  if (def.types.length !== 1 || !isPrimitive(def.types[0])) return;
  const expected = expectedJsType(def.types[0]);
  if (!expected) return;

  if (!Array.isArray(value)) {
    if (value !== null && typeof value !== expected) {
      issues.push({
        severity: 'error', code: 'invalid-type', path: `${rt}.${key}`,
        message: `'${key}' must be ${def.types[0]} (JS ${expected}), got ${typeof value}`,
        aspect: 'structural',
      });
    }
  } else {
    for (let i = 0; i < value.length; i++) {
      if (value[i] !== null && typeof value[i] !== expected) {
        issues.push({
          severity: 'error', code: 'invalid-type', path: `${rt}.${key}[${i}]`,
          message: `'${key}[${i}]' must be ${def.types[0]}, got ${typeof value[i]}`,
          aspect: 'structural',
        });
      }
    }
  }
}

function checkComplexType(
  issues: ValidationIssue[], rt: string, key: string,
  value: unknown, def: ElementDef,
): void {
  if (def.types.every(t => isPrimitive(t))) return;
  const items = Array.isArray(value) ? value : [value];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item !== null && item !== undefined && (typeof item !== 'object' || Array.isArray(item))) {
      const idx = Array.isArray(value) ? `[${i}]` : '';
      issues.push({
        severity: 'error', code: 'invalid-type', path: `${rt}.${key}${idx}`,
        message: `'${key}${idx}' must be an object, got ${typeof item}`,
        aspect: 'structural',
      });
    }
  }
}

// ── Main validator ──────────────────────────────────────────────────────

export function validateLocally(resource: Record<string, unknown>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (!resource.resourceType) {
    issues.push({ severity: 'error', code: 'missing-resource-type',
      message: 'Missing required field: resourceType', aspect: 'structural' });
    return issues;
  }
  if (typeof resource.resourceType !== 'string') {
    issues.push({ severity: 'error', code: 'invalid-resource-type', path: 'resourceType',
      message: `resourceType must be a string, got ${typeof resource.resourceType}`, aspect: 'structural' });
    return issues;
  }

  const rt = resource.resourceType;
  const resourceDef = r4Schema.resources[rt];
  if (!resourceDef) {
    issues.push({ severity: 'warning', code: 'unknown-resource-type', path: 'resourceType',
      message: `Unknown FHIR R4 resource type: ${rt}`, aspect: 'structural' });
    return issues;
  }

  const { fields, choiceBase } = buildFieldMap(resourceDef);

  // Unknown fields
  for (const key of Object.keys(resource)) {
    if (key === 'resourceType' || key.startsWith('_')) continue;
    if (!fields.has(key)) {
      issues.push({ severity: 'error', code: 'unknown-element', path: `${rt}.${key}`,
        message: `Unknown element '${key}' on ${rt}`, aspect: 'structural' });
    }
  }

  checkRequiredFields(issues, rt, resource, resourceDef, choiceBase);
  checkFieldTypes(issues, rt, resource, fields);

  return issues;
}

function validateBackbone(
  issues: ValidationIssue[],
  rt: string,
  parentField: string,
  idx: string,
  obj: Record<string, unknown>,
  children: Record<string, ElementDef>,
): void {
  // Build valid names including choice expansions
  const validNames = new Set<string>(['id', 'extension', 'modifierExtension']);
  const choiceGroups = new Map<string, ElementDef>();

  for (const [name, def] of Object.entries(children)) {
    if (name.endsWith('[x]')) {
      const baseName = name.slice(0, -3);
      for (const typeName of def.types) {
        validNames.add(baseName + capitalize(typeName));
      }
      choiceGroups.set(name, def);
    } else {
      validNames.add(name);
    }
  }

  const prefix = `${rt}.${parentField}${idx}`;

  // Unknown fields
  for (const key of Object.keys(obj)) {
    if (key.startsWith('_')) continue;
    if (!validNames.has(key)) {
      issues.push({
        severity: 'error', code: 'unknown-element', path: `${prefix}.${key}`,
        message: `Unknown element '${key}' on ${rt}.${parentField}`,
        aspect: 'structural',
      });
    }
  }

  // Required fields
  for (const [name, def] of Object.entries(children)) {
    if (def.min < 1) continue;
    if (name.endsWith('[x]')) {
      const baseName = name.slice(0, -3);
      const hasAny = def.types.some(t => obj[baseName + capitalize(t)] !== undefined);
      if (!hasAny) {
        issues.push({
          severity: 'error', code: 'required-field-missing', path: `${prefix}.${name}`,
          message: `Required field '${name}' is missing in ${rt}.${parentField}`,
          aspect: 'structural',
        });
      }
    } else if (obj[name] === undefined) {
      issues.push({
        severity: 'error', code: 'required-field-missing', path: `${prefix}.${name}`,
        message: `Required field '${name}' is missing in ${rt}.${parentField}`,
        aspect: 'structural',
      });
    }
  }
}

/** Number of known R4 resource types — used for the upsell message. */
export const RESOURCE_TYPE_COUNT = Object.keys(r4Schema.resources).length;
