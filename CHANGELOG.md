# Changelog

All notable changes to `@records-fhir/cli` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] — 2026-12-06

### Added

- Add generic `records project-check --preset <name>` command (with `synderai` as the first registered preset) so partner-specific workflows stay behind an explicit preset adapter rather than growing the generic top-level CLI surface.
- Add `records serve-inferno-wrapper` command to start a local, database-free ONC Inferno compatible `fhir-validator-wrapper` HTTP server backed by `@records-fhir/validator`.
- Add `npm run oss:audit-cli` boundary enforcement verifying that `cli/` never imports private Records server/client/shared code or `@records-fhir/validator/internal/*`.

### Changed

- Remove the obsolete `cli/src/data/fhir-r4-elements.json` snapshot and `copy-data.mjs` build step; derive known R4 resource type count directly from `@records-fhir/validation-types` and align local-mode terminal messaging with the true OSS vs. Records boundary.
- Retain `records synderai-check` as an explicit compatibility alias for `records project-check --preset synderai`.
- Build against `@records-fhir/validator` `^0.16.5` and `@records-fhir/validation-types` `^0.6.0`.

## [0.2.0] — 2026-11-25

### Added

- Add `synderai-check` command for manifest- or directory-driven LAB, EPS, and
  HDR validation gates with optional Health Samurai Aidbox R4 upload/cleanup,
  `.fsh.twig` template and `getters/*.php` candidate mapping, reproducible
  evidence/findings export, and optional GitHub issue verification.
- Add `validate-project --synthetic-workspace` for isolated `0700` temporary
  SUSHI/FSH compilation and local validation on both macOS and Linux.
- Build against `@records-fhir/validator` 0.11.0 and `@records-fhir/validation-types` 0.2.6.

### Fixed

- Harden local Ollama (`qwen3.8:27b`) finding-review draft generation in
  `local-ollama.ts` and `issue-proposal-execution.ts`: use built-in `node:http`
  loopback transport to bypass Node undici's 300s `headersTimeout`, keep
  intermediate batches warm (`keep_alive: '5m'`, `0` on final batch), scope
  schema URL enums per finding, and preserve sanitized `/*ResourceType*/` paths.
- Report completed runs without a conformance decision immediately during a
  `release-check`.

## [0.1.3] — 2026-10-11

### Added

- Scoped `release-check`, read-only `verify-findings`, correction exports and
  bounded offline issue-analysis/proposal commands for generator review loops.
- Guarded local operator and handover commands with immutable input checks,
  metadata/hash receipts and explicit human review artifacts.
- Build against Validator 0.9.0 and Validation Types 0.1.14.

- `--fhir-version <R4|R5|R6>` option for `validate-file --engine`, threading the
  target FHIR version through to the validator engine (previously every input
  was validated as R4). When the flag is absent and a resource carries
  R5-indicative elements (e.g. `Procedure.occurrenceDateTime`), a stderr notice
  points out that R4 is assumed.

### Fixed

- Keep request deadlines active through successful and error response bodies;
  retries release the preceding response and timeout before starting again.
- Apply the same fallback validation-score weights in structural, local engine
  and remote modes, while preserving an explicit server score of zero.

- `validate-file --format json` output larger than 64KB no longer truncates
  when piped: the CLI now waits for stdout to drain before exiting.

## [0.1.2] - 2026-06-09

### Fixed

- Point npm repository metadata directly to the public `medvertical/records-cli` repository root.

## [0.1.1] - 2026-06-09

### Added

- Initial public freemium release of Records CLI.
- Free local `validate-file` workflow for FHIR JSON files.
- Optional local `--engine` mode using `@records-fhir/validator`.
- JUnit and JSON output for CI pipelines.
- Records API workflows for teams with a Records instance: status, validate, run, server, baseline, profile, export, and config commands.
- `.recordsrc` configuration with hierarchical resolution: flags, env, project, user, defaults.
- Deterministic exit codes for CI/CD integration: 0=PASS, 1=FAIL, 2=WARN, 3=ERROR.
- HTTP client with retry logic for Records API workflows.
