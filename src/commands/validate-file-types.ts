import type { ValidationIssue } from '../local-validator.js';

export type ValidationOutputFormat = 'human' | 'json' | 'junit';

export type FhirVersion = 'R4' | 'R5' | 'R6';

export interface ValidateFileCommandOptions {
  engine?: boolean;
  fhirVersion?: FhirVersion;
  format: ValidationOutputFormat;
  profile?: string;
  remote?: boolean;
}

export interface FileValidationResult {
  file: string;
  resourceType: string;
  issues: ValidationIssue[];
  score: number;
  mode: 'local' | 'engine' | 'full';
}

export interface DetailedValidationApiResponse {
  success?: boolean;
  data?: DetailedValidationResult;
  issues?: ValidationIssue[];
  summary?: { score?: number };
  overallScore?: number;
  validationScore?: number;
}

export interface DetailedValidationResult {
  issues?: ValidationIssue[];
  summary?: { score?: number };
  overallScore?: number;
  validationScore?: number;
}
