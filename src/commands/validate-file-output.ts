import {
  isErrorValidationSeverity,
  isInformationValidationSeverity,
} from '@records-fhir/validation-types';
import type { OutputFormatter } from '../output.js';
import { getResourceTypeCount } from '../local-validator.js';
import type { FileValidationResult, ValidationOutputFormat } from './validate-file-types.js';

function countErrors(result: FileValidationResult): number {
  return result.issues.filter((issue) => isErrorValidationSeverity(issue.severity)).length;
}

function countWarnings(result: FileValidationResult): number {
  return result.issues.filter((issue) => issue.severity === 'warning').length;
}

function countInformation(result: FileValidationResult): number {
  return result.issues.filter((issue) => isInformationValidationSeverity(issue.severity)).length;
}

function validXmlCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
}

export function escapeXml(value: string): string {
  return Array.from(value)
    .filter(validXmlCharacter)
    .join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildValidationJUnit(results: FileValidationResult[]): string {
  const failedFiles = results.filter((result) => countErrors(result) > 0).length;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites tests="${results.length}" failures="${failedFiles}">`,
  ];
  for (const result of results) {
    const errors = result.issues.filter((issue) => isErrorValidationSeverity(issue.severity));
    const hasFailure = errors.length > 0;
    lines.push(`  <testsuite name="${escapeXml(result.file)}" tests="1" failures="${hasFailure ? 1 : 0}">`);
    if (!hasFailure) {
      lines.push(`    <testcase name="${escapeXml(result.resourceType)}" classname="${escapeXml(result.file)}"/>`);
    } else {
      const first = errors[0]!;
      const body = errors.map((issue) => `${escapeXml(issue.path ?? '')}: ${escapeXml(issue.message)}`).join('\n');
      const summaryMessage = errors.length === 1
        ? first.message
        : `${errors.length} validation errors (first: ${first.message})`;
      lines.push(`    <testcase name="${escapeXml(result.resourceType)}" classname="${escapeXml(result.file)}">`);
      lines.push(`      <failure message="${escapeXml(summaryMessage)}" type="${escapeXml(first.code)}">${body}</failure>`);
      lines.push('    </testcase>');
    }
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>');
  return lines.join('\n');
}

function printJson(out: OutputFormatter, results: FileValidationResult[]): void {
  out.printResult({
    success: !results.some(result => countErrors(result) > 0),
    mode: results[0]?.mode ?? 'local',
    files: results.length,
    results: results.map((result) => ({
      file: result.file,
      resourceType: result.resourceType,
      score: result.score,
      mode: result.mode,
      errors: countErrors(result),
      warnings: countWarnings(result),
      issues: result.issues,
    })),
  });
}

function printFreemiumUpsell(out: OutputFormatter): void {
  out.printHuman('');
  out.printHuman('\u2500'.repeat(60));
  out.printHuman(`\u2713 Local structural validation complete (${getResourceTypeCount()} R4 resource types via @records-fhir/validator)`);
  out.printHuman('  Tip: pass --engine (or use records-fhir-validator) for full local 7-aspect OSS validation.');
  out.printHuman('');
  out.printHuman('\uD83D\uDD12 Continuous FHIR DataOps with Records:');
  out.printHuman('   Live FHIR-server runs · Baselines & drift gates · Team triage');
  out.printHuman('   Cross-resource anomaly · Workspace modules · Evidence reports');
  out.printHuman('');
  out.printHuman('   → Set RECORDS_API_URL and RECORDS_AUTH_TOKEN');
  out.printHuman('   → Run with --remote for tenant-configured server validation');
  out.printHuman('   → https://medvertical.com/records');
  out.printHuman('\u2500'.repeat(60));
}

function printHuman(out: OutputFormatter, results: FileValidationResult[]): void {
  for (const result of results) {
    const errors = countErrors(result);
    const warnings = countWarnings(result);
    const infos = countInformation(result);
    const emoji = errors > 0 ? '\u274C' : warnings > 0 ? '\u26A0\uFE0F' : '\u2705';
    out.printHuman(`${emoji} ${result.file} — ${errors} error${errors !== 1 ? 's' : ''}, ${warnings} warning${warnings !== 1 ? 's' : ''}, ${infos} info (Score: ${result.score}/100)`);
    if (errors > 0) {
      out.printHuman('  ERRORS:');
      for (const issue of result.issues.filter((item) => isErrorValidationSeverity(item.severity))) {
        out.printHuman(`    [${issue.aspect || 'structural'}] ${issue.path || ''}: ${issue.message}`);
      }
    }
    if (warnings > 0) {
      out.printHuman('  WARNINGS:');
      for (const issue of result.issues.filter((item) => item.severity === 'warning')) {
        out.printHuman(`    [${issue.aspect || 'structural'}] ${issue.path || ''}: ${issue.message}`);
      }
    }
  }
  if (results.some((result) => result.mode === 'local')) printFreemiumUpsell(out);
}

export function printValidationResults(
  out: OutputFormatter,
  format: ValidationOutputFormat,
  results: FileValidationResult[],
): void {
  if (format === 'json') printJson(out, results);
  else if (format === 'junit') console.log(buildValidationJUnit(results));
  else printHuman(out, results);
}
