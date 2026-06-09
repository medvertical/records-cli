# Changelog

All notable changes to `@records-fhir/cli` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
