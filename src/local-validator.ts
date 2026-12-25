/**
 * Local FHIR structural validator — routes through `@records-fhir/validator`
 * so the CLI shares the canonical structural validation engine without
 * maintaining a separate schema implementation.
 */
import { R4_ALL_RESOURCE_TYPES } from '@records-fhir/validation-types';
import { validateStructureWithEngine, type ValidationIssue } from './engine-validator.js';

export type { ValidationIssue };

export async function validateLocally(
  resource: Record<string, unknown>,
  fhirVersion: 'R4' | 'R5' | 'R6' = 'R4',
): Promise<ValidationIssue[]> {
  return validateStructureWithEngine(resource, fhirVersion);
}

/** Number of known R4 resource types — derived from `@records-fhir/validation-types`. */
export function getResourceTypeCount(): number {
  return R4_ALL_RESOURCE_TYPES.length;
}
