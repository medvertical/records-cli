import type { Command } from 'commander';
import { resolveOptions } from '../config.js';
import { RecordsClient } from '../client.js';
import { OutputFormatter } from '../output.js';
import { ExitCode } from '../types.js';
import { CLIError } from '../errors.js';
import { validateLocally, RESOURCE_TYPE_COUNT } from '../local-validator.js';
import { validateWithEngine } from '../engine-validator.js';
import type { ValidationIssue } from '../local-validator.js';
import { readFileSync, existsSync, statSync, readdirSync } from 'fs';
import { resolve, extname, basename } from 'path';

interface FileValidationResult {
  file: string;
  resourceType: string;
  issues: ValidationIssue[];
  score: number;
  mode: 'local' | 'full';
}

interface DetailedValidationApiResponse {
  success?: boolean;
  data?: {
    issues?: ValidationIssue[];
    summary?: { score?: number };
    overallScore?: number;
    validationScore?: number;
  };
  issues?: ValidationIssue[];
  summary?: { score?: number };
  overallScore?: number;
  validationScore?: number;
}

function unwrapDetailedValidationResult(response: DetailedValidationApiResponse) {
  return response.data ?? response;
}

function collectJsonFiles(inputPath: string): string[] {
  const resolved = resolve(inputPath);
  if (!existsSync(resolved)) {
    throw CLIError.invalidInput(`Path not found: ${inputPath}`);
  }

  const stat = statSync(resolved);
  if (stat.isFile()) {
    return [resolved];
  }

  if (stat.isDirectory()) {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(resolve(dir, entry.name));
        else if (extname(entry.name) === '.json') files.push(resolve(dir, entry.name));
      }
    };
    walk(resolved);
    return files;
  }

  return [resolved];
}

function printFreemiumUpsell(out: OutputFormatter): void {
  out.printHuman('');
  out.printHuman('\u2500'.repeat(60));
  out.printHuman(`\u2713 Structural validation complete (${RESOURCE_TYPE_COUNT} R4 resource types)`);
  out.printHuman('  Checked: required fields, cardinality, types, unknown elements');
  out.printHuman('');
  out.printHuman('\uD83D\uDD12 7 additional aspects available with Records:');
  out.printHuman('   Profile \u00B7 Terminology \u00B7 Reference \u00B7 Invariant');
  out.printHuman('   Custom Rules \u00B7 Metadata \u00B7 Cross-Resource Anomaly');
  out.printHuman('   + Evidence Reports with reproducibility contract');
  out.printHuman('');
  out.printHuman('   \u2192 Set RECORDS_API_URL and RECORDS_AUTH_TOKEN');
  out.printHuman('   \u2192 https://medvertical.com/records');
  out.printHuman('\u2500'.repeat(60));
}

export function registerValidateFileCommand(program: Command): void {
  program
    .command('validate-file')
    .description('Validate FHIR resource files (local structural check or full 8-aspect via API)')
    .argument('<path>', 'JSON file or directory to validate')
    .option('--profile <url>', 'Validate against a specific profile URL')
    .option('--format <type>', 'Output format: human, json, junit', 'human')
    .option('--engine', 'Use the @records-fhir/validator engine locally (richer than the schema-only default)')
    .action(async (inputPath, opts, cmd) => {
      const globalOpts = cmd.optsWithGlobals();
      const options = resolveOptions(globalOpts);
      const out = new OutputFormatter(options);
      const hasApi = !!options.apiUrl && options.apiUrl !== 'http://localhost:3000';

      try {
        const files = collectJsonFiles(inputPath);
        if (files.length === 0) {
          const exitCode = out.printError(CLIError.invalidInput(
            'No JSON files found', `Check path: ${inputPath}`));
          process.exit(exitCode);
        }

        const results: FileValidationResult[] = [];

        for (const file of files) {
          let raw: string;
          try {
            raw = readFileSync(file, 'utf-8');
          } catch {
            results.push({
              file: basename(file), resourceType: 'unknown',
              issues: [{ severity: 'error', code: 'file-read-error', message: `Cannot read file: ${file}` }],
              score: 0, mode: 'local',
            });
            continue;
          }

          let resource: Record<string, unknown>;
          try {
            resource = JSON.parse(raw);
          } catch (e) {
            results.push({
              file: basename(file), resourceType: 'unknown',
              issues: [{ severity: 'error', code: 'json-parse-error', message: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` }],
              score: 0, mode: 'local',
            });
            continue;
          }

          if (hasApi && options.authToken) {
            // Full mode: send to Records API
            try {
              const client = new RecordsClient(options);
              const body: Record<string, unknown> = { resource };
              if (opts.profile) body.profileUrl = opts.profile;

              const apiResult = await client.post<DetailedValidationApiResponse>(
                '/api/validation/validate-resource-detailed',
                body,
              );
              const detailedResult = unwrapDetailedValidationResult(apiResult);
              const allIssues = detailedResult.issues ?? [];
              const score = detailedResult.summary?.score
                ?? detailedResult.overallScore
                ?? detailedResult.validationScore
                ?? (allIssues.some(i => i.severity === 'error') ? 0 : 100);

              results.push({
                file: basename(file),
                resourceType: (resource.resourceType as string) || 'unknown',
                issues: allIssues,
                score,
                mode: 'full',
              });
            } catch {
              // API failed — fall back to local
              const issues = validateLocally(resource);
              const errors = issues.filter(i => i.severity === 'error').length;
              results.push({
                file: basename(file),
                resourceType: (resource.resourceType as string) || 'unknown',
                issues, score: errors === 0 ? 100 : Math.max(0, 100 - errors * 20),
                mode: 'local',
              });
            }
          } else if (opts.engine) {
            // Engine mode: real @records-fhir/validator, no API needed
            try {
              const issues = await validateWithEngine(resource, opts.profile);
              const errors = issues.filter(i => i.severity === 'error').length;
              results.push({
                file: basename(file),
                resourceType: (resource.resourceType as string) || 'unknown',
                issues, score: errors === 0 ? 100 : Math.max(0, 100 - errors * 20),
                mode: 'local',
              });
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              results.push({
                file: basename(file), resourceType: (resource.resourceType as string) || 'unknown',
                issues: [{ severity: 'error', code: 'engine-error', message: `Engine validation failed: ${msg}` }],
                score: 0, mode: 'local',
              });
            }
          } else {
            // Local mode: structural only
            const issues = validateLocally(resource);
            const errors = issues.filter(i => i.severity === 'error').length;
            results.push({
              file: basename(file),
              resourceType: (resource.resourceType as string) || 'unknown',
              issues, score: errors === 0 ? 100 : Math.max(0, 100 - errors * 20),
              mode: 'local',
            });
          }
        }

        // Output
        if (opts.format === 'json' || options.json) {
          out.printResult({
            success: true,
            mode: results[0]?.mode ?? 'local',
            files: results.length,
            results: results.map(r => ({
              file: r.file, resourceType: r.resourceType,
              score: r.score, mode: r.mode,
              errors: r.issues.filter(i => i.severity === 'error').length,
              warnings: r.issues.filter(i => i.severity === 'warning').length,
              issues: r.issues,
            })),
          });
        } else if (opts.format === 'junit') {
          // JUnit XML for CI/CD
          const lines = ['<?xml version="1.0" encoding="UTF-8"?>'];
          const totalErrors = results.reduce((n, r) => n + r.issues.filter(i => i.severity === 'error').length, 0);
          lines.push(`<testsuites tests="${results.length}" failures="${totalErrors}">`);
          for (const r of results) {
            const errors = r.issues.filter(i => i.severity === 'error');
            lines.push(`  <testsuite name="${r.file}" tests="1" failures="${errors.length}">`);
            if (errors.length === 0) {
              lines.push(`    <testcase name="${r.resourceType}" classname="${r.file}"/>`);
            } else {
              lines.push(`    <testcase name="${r.resourceType}" classname="${r.file}">`);
              for (const e of errors) {
                lines.push(`      <failure message="${escapeXml(e.message)}" type="${e.code}">${escapeXml(e.path || '')}: ${escapeXml(e.message)}</failure>`);
              }
              lines.push('    </testcase>');
            }
            lines.push('  </testsuite>');
          }
          lines.push('</testsuites>');
          console.log(lines.join('\n'));
        } else {
          // Human-readable
          for (const r of results) {
            const errors = r.issues.filter(i => i.severity === 'error').length;
            const warnings = r.issues.filter(i => i.severity === 'warning').length;
            const infos = r.issues.filter(i => i.severity === 'information').length;
            const emoji = errors > 0 ? '\u274C' : warnings > 0 ? '\u26A0\uFE0F' : '\u2705';

            out.printHuman(`${emoji} ${r.file} \u2014 ${errors} error${errors !== 1 ? 's' : ''}, ${warnings} warning${warnings !== 1 ? 's' : ''}, ${infos} info (Score: ${r.score}/100)`);

            if (errors > 0) {
              out.printHuman('  ERRORS:');
              for (const i of r.issues.filter(i => i.severity === 'error')) {
                out.printHuman(`    [${i.aspect || 'structural'}] ${i.path || ''}: ${i.message}`);
              }
            }
            if (warnings > 0) {
              out.printHuman('  WARNINGS:');
              for (const i of r.issues.filter(i => i.severity === 'warning')) {
                out.printHuman(`    [${i.aspect || 'structural'}] ${i.path || ''}: ${i.message}`);
              }
            }
          }

          if (results.some(r => r.mode === 'local')) {
            printFreemiumUpsell(out);
          }
        }

        const hasErrors = results.some(r => r.issues.some(i => i.severity === 'error'));
        process.exit(hasErrors ? ExitCode.FAIL : ExitCode.PASS);

      } catch (error) {
        const exitCode = out.printError(error);
        process.exit(exitCode);
      }
    });
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
