import { ExitCode } from './types.js';
import type { ReleaseCheckResult } from './release-check.js';

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function releaseCheckJUnit(result: ReleaseCheckResult): string {
  const failed = result.exitCode !== ExitCode.PASS;
  const message = result.delta?.regression?.detected
    ? `Regression detected${result.delta.regression.severity ? ` (${result.delta.regression.severity})` : ''}`
    : `Quality gate: ${result.status}`;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="records-release-check" tests="1" failures="${failed ? 1 : 0}" errors="0">`,
    `  <testcase name="run-${result.run.id}" classname="records.release-check">`,
  ];
  if (failed) lines.push(`    <failure type="release-check" message="${escapeXml(message)}"/>`);
  lines.push(`    <system-out>${escapeXml(JSON.stringify(result))}</system-out>`);
  lines.push('  </testcase>', '</testsuite>');
  return lines.join('\n');
}

export function releaseCheckErrorJUnit(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<testsuite name="records-release-check" tests="1" failures="0" errors="1">',
    '  <testcase name="release-check" classname="records.release-check">',
    `    <error type="operational-error" message="${escapeXml(message)}"/>`,
    '  </testcase>',
    '</testsuite>',
  ].join('\n');
}
