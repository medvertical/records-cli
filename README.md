# @records-fhir/cli

Command-line FHIR validation for local files, CI pipelines, and Records-powered
data-quality workflows.

The public CLI has two modes:

- **Free local mode** validates FHIR JSON files without a Records server. It is
  designed for fast developer feedback and lightweight CI gates.
- **Free online validator & stateless HTTP `$validate` API** — test a single
  synthetic FHIR R4/R4B/R5/R6 JSON or XML resource in the browser without
  installing anything at
  [validator.records.medvertical.com](https://validator.records.medvertical.com)
  (34 preloaded IGs including ISiK, MII KDS, KBV, HL7 Europe / EHDS, IPS, CH
  Core, US Core, Da Vinci, mCODE; zero payload retention) or call
  `POST https://validator.records.medvertical.com/api/public-validator/fhir/$validate?fhirVersion=R4`.
- **Records mode** connects to a commercial Records instance for advanced
  workflows: full configured validation, baselines, drift comparison, profile
  management, multi-server runs, and evidence exports.

Records itself is a commercial MedVertical product. The CLI is an open
distribution surface for local validation and for integrating with Records.

## Install

```bash
# Run without installing
npx @records-fhir/cli validate-file ./patient.json

# Project-local install
npm install --save-dev @records-fhir/cli

# Global install
npm install -g @records-fhir/cli
```

## Quick Start

```bash
# Free local structural validation
records validate-file ./patient.json

# Richer local validation using @records-fhir/validator
records validate-file ./patient.json --engine

# Machine-readable CI output
records validate-file ./fhir-resources --format junit > fhir-validation.xml
records validate-file ./fhir-resources --format json
```

## What Works Without Records

`records validate-file <path>` runs locally and requires no API key.

Local mode checks:

- known FHIR R4 `resourceType`
- required fields
- primitive type correctness
- scalar vs. array cardinality
- unknown elements
- JSON parse failures

Use `--engine` to run the local `@records-fhir/validator` engine path for a
richer check without connecting to a Records API.

```bash
records validate-file ./bundle.json --engine --format json
records validate-file ./resources --format junit > test-results.xml
```

## What Requires Records

The commands below require a Records instance and, for protected deployments,
`RECORDS_API_URL` plus `RECORDS_AUTH_TOKEN`:

- `records status`
- `records validate <server-id>`
- `records run list`
- `records run show <run-id>`
- `records server list`
- `records server add <url>`
- `records server status`
- `records baseline set <run-id>`
- `records baseline compare`
- `records profile list`
- `records profile install <package>`
- `records export <run-id|latest>`

Records mode adds:

- configured 8-aspect validation
- profile and terminology validation
- server-side run history
- baselines and drift comparison
- evidence reports
- deployment and environment context

```bash
export RECORDS_API_URL="https://records.example.com/api"
export RECORDS_AUTH_TOKEN="..."

records validate 1 --environment prod --json
records baseline compare --server-id 1
records export latest --server-id 1 --output evidence.json
```

## CI Example

```yaml
- name: FHIR local validation
  run: npx @records-fhir/cli validate-file ./fhir --format junit > fhir-validation.xml
```

```yaml
- name: Records full validation
  run: npx @records-fhir/cli validate-file ./fhir --format junit > fhir-validation.xml
  env:
    RECORDS_API_URL: ${{ secrets.RECORDS_API_URL }}
    RECORDS_AUTH_TOKEN: ${{ secrets.RECORDS_AUTH_TOKEN }}
```

## Global Options

| Option | Short | Description |
| --- | --- | --- |
| `--api-url <url>` | | Records API base URL |
| `--server-id <id>` | `-s` | Default FHIR server ID |
| `--environment <env>` | `-e` | Environment label (`dev`, `test`, `staging`, `prod`) |
| `--json` | `-j` | JSON output |
| `--quiet` | `-q` | Suppress non-essential output |
| `--verbose` | `-v` | Detailed output |
| `--no-color` | | Disable colored output |
| `--timeout <ms>` | | HTTP request timeout |
| `--auth-token <token>` | | Records authentication token |

## Exit Codes

| Code | Signal | Meaning |
| --- | --- | --- |
| `0` | PASS | All checks passed |
| `1` | FAIL | Critical validation failure |
| `2` | WARN | Warning threshold breached |
| `3` | ERROR | CLI, configuration, or infrastructure error |

## Configuration

The CLI reads configuration from `.recordsrc`:

```json
{
  "apiUrl": "http://localhost:3000/api",
  "defaultServerId": 1,
  "defaultEnvironment": "prod",
  "outputFormat": "human",
  "authToken": null,
  "timeout": 30000,
  "retryAttempts": 3
}
```

Resolution order:

1. CLI flags
2. Environment variables
3. Project `.recordsrc`
4. User `~/.recordsrc`
5. Built-in defaults

## Documentation & Links

- [Free online FHIR validator (no login, zero retention)](https://validator.records.medvertical.com) — direct presets for [R4](https://validator.records.medvertical.com/r4), [R5](https://validator.records.medvertical.com/r5), [R6](https://validator.records.medvertical.com/r6), [XML](https://validator.records.medvertical.com/xml), [ISiK](https://validator.records.medvertical.com/isik), [MII](https://validator.records.medvertical.com/mii), [EHDS](https://validator.records.medvertical.com/ehds), [IPS](https://validator.records.medvertical.com/ips), [US Core](https://validator.records.medvertical.com/us-core), and [Da Vinci](https://validator.records.medvertical.com/davinci)
- [Stateless HTTP `$validate` API](https://validator.records.medvertical.com/about) (`POST https://validator.records.medvertical.com/api/public-validator/fhir/$validate?fhirVersion=R4`)
- [CLI overview & quickstart](https://medvertical.com/developers/cli)
- [Guide: How to Add a FHIR Validation Gate to GitHub Actions](https://medvertical.com/blog/fhir-validation-gate-github-actions)
- [CI/CD quality gate use case](https://medvertical.com/use-cases/cicd-quality-gate)
- [Open-source validator engine (`@records-fhir/validator`)](https://medvertical.com/validator)
- [MedVertical Records platform](https://medvertical.com/records) · [Public demo (no sign-up)](https://records.medvertical.com/demo)

## License

Apache-2.0.
