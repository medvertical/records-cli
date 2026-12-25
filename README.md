# @records-fhir/cli

Command-line FHIR workflow client for Records automation pipelines and local
FHIR file validation powered by `@records-fhir/validator`.

For pure stateless local or CI validation of JSON/XML/NDJSON files without
Records workflows, you can also run `records-fhir-validator` directly from
`@records-fhir/validator`.

The public CLI has two modes:

- **Free local mode** routes directly through `@records-fhir/validator` with no
  Records server or API key.
- **Records remote mode** uses narrow tenant-bound credentials for live
  resource validation, release checks, finding verification, correction
  handoffs, and preset project gates. It is not a browser session or a general
  workspace credential.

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
richer check without connecting to a Records API. Engine validation defaults
to FHIR R4; pass `--fhir-version R5` (or `R6`) for resources from newer
FHIR releases.

For a validated resource, `score` uses the shared Records issue-count score:
`max(0, 100 - 15 × errors - 5 × warnings - information)`. Local structural,
local engine and remote fallback scoring use the same formula. Remote mode
preserves the API's supplied resource score. This score describes the issues
from the selected checks; it is separate from run-level resource coverage.
File-reading, parsing and engine failures return an operational result with
score 0, rather than a completed validation score.

```bash
records validate-file ./bundle.json --engine --format json
records validate-file ./r5-resources --engine --fhir-version R5
records validate-file ./resources --format junit > test-results.xml
```

## Local FSH projects, preset project checks, and Inferno wrapper (`0.3.0`)

- `records validate-project <dir>` compiles and validates clean R4 FSH-only
  projects locally using an isolated installed SUSHI and exact-version local
  package cache. Pass `--synthetic-workspace` on macOS or Linux for an isolated
  `0700` temporary workspace cleaned in `finally`, or omit it to require checked
  Linux `tmpfs` scratch. It returns metadata-only FSH source references and
  before/after reviews without server writes.
- `records project-check --preset synderai [LAB|EPS|HDR]` (compatibility alias:
  `records synderai-check`) runs a preset-backed dry-run local source inspection
  (`--dry-run`) or an authenticated Records release gate with optional Aidbox R4
  upload/cleanup (`--upload-aidbox`), findings/evidence export, and
  `--issue-manifest` verification.
- `records serve-inferno-wrapper` starts a local, database-free ONC Inferno
  compatible `fhir-validator-wrapper` HTTP server (`127.0.0.1:4567` by default)
  powered by `@records-fhir/validator`:

```bash
records serve-inferno-wrapper \
  --port 4567 \
  --host 127.0.0.1 \
  --fhir-version R4 \
  --ig hl7.fhir.us.core#6.1.0 \
  --package-cache ~/.fhir/packages
```

Options include `-p, --port <number>`, `-H, --host <address>`, repeatable
`--ig <id#version>` pins resolved strictly from the local cache,
`--package-cache <dir>`, `--fhir-version <R4|R5>`, and
`--no-allow-example-urls`. The wrapper has no authentication; keep it bound to
a loopback address unless running on a trusted private network.

See [medvertical.com/developers](https://medvertical.com/developers) for
workflow documentation covering privacy, package locking, and CI integration.

## What Requires Records

The commands below require a Records instance and, for protected deployments,
`RECORDS_API_URL` plus a tenant-bound workspace key in `RECORDS_AUTH_TOKEN`.
Workspace keys carry one explicit scope and are not interchangeable:

- `live-validation` — configured live resource validation
- `agent-tools` — live validation plus read-only run, comparison, issue-export and finding-verification access
- `release-check` — run, gate/delta, baseline, and evidence automation

`validate-file --remote` accepts either `live-validation` or `agent-tools`.
External API URLs must use HTTPS; HTTP is accepted only for loopback development.

Records live-validation mode adds:

- configured 8-aspect validation
- profile and terminology validation
- centrally configured profile, terminology, and rule behavior

```bash
export RECORDS_API_URL="https://records.example.com/api"
export RECORDS_AUTH_TOKEN="records_pro_..."

records validate-file ./patient.json --remote --format json

# With a release-check scoped key:
records release-check \
  --server-id 42 \
  --use-baseline \
  --job-timeout 1800000 \
  --format json \
  --evidence-output ./artifacts/records-evidence.json
```

`release-check` also saves `records-findings.json` by default. Use
`--findings-output ./artifacts/findings.json` and optionally `--findings-mode raw`
to include suppressed findings. Resource IDs are pseudonymized; include them
only with the explicit `--include-resource-ids` option and the corresponding
workspace permission. Partial or truncated exports cannot produce a passing
release check. On an operational error, `--diagnostics-output` (default
`records-release-error.json`) records the run ID and available artifacts. An
incompatible baseline comparison still preserves findings and an independent
run report; it does not promote the baseline.

The local CLI source also accepts repeated `--search-filter 'name=value'` options
for distinct FHIR search parameters. For example,
`--resource-types Bundle --search-filter '_tag=https://records.example/dataset|release-5'`
selects a candidate release instead of scanning the previous and new documents
together. Quote token values in the shell. Duplicate parameter names are rejected
to prevent silent scope changes; use the intended FHIR value syntax explicitly.
Changing the selection does not waive the server's baseline comparability checks
or prove that the same generator scenarios were tested.

## GitHub-led remediation

Fix the generator or source data, upload the regenerated dataset, and run another
release check. GitHub owns the work item and discussion. Records verifies the
finding groups; creating a Records triage item is optional.

Store a manifest beside the generator, using `findingIdentity` objects from the
originating run export. One GitHub issue can cover several groups:

```json
{
  "schemaVersion": 1,
  "issues": [
    {
      "url": "https://github.com/example/synthetic-data/issues/15",
      "sourceRunId": 2451,
      "findings": [
        { "kind": "logical", "signature": "logical:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
        { "kind": "data-quality", "signature": "dqa:records.core@1.0.0:missing-code" }
      ]
    }
  ]
}
```

The signatures above are illustrative; copy actual identities from your export.
Legacy exports without an identity require a new originating validation run.
The manifest contains references, not resource payloads. The local source accepts
up to 200 issues, 2,000 distinct groups per issue and 10,000 references in total. The manifest is a local CLI collection, validated by one CLI parser using the
shared finding-identity contract; it is not an API request. The API request and
response schemas remain limited to 50 groups. The CLI verifies each issue in
sequential batches of at most 50 groups, combining all groups for that issue in
`verification` while preserving each bounded API response in `batches`. Every
batch must pass before an issue can resolve.

```bash
# agent-tools or release-check scoped key, using the later run's actual ID
records verify-findings --manifest ./records-github-findings.json \
  --run-id 2452 --json --output ./artifacts/github-verification.json
```

Results are `resolved`, `persists`, `not_comparable` or `inconclusive`. Exit code
0 requires every linked group to resolve; 1 means a finding persists; 3 means
an operational error or any inconclusive/incompatible evidence. The command
never changes GitHub or Records triage status. A later complete run must use
the same server, environment, cohort, profiles, terminology and policy. A
validator upgrade is allowed under the same verification policy as triage and
reported explicitly as `validatorChanged`. A suppressed finding still persists;
a renamed diagnostic with the same code, normalized path and rule remains
inconclusive until the originating cases are re-evaluated;
a missing or unevaluable DQA evaluation cannot confirm a fix. For the increase
from 250 to 500 patients, use an explicit comparable cohort rather than treating
the larger full dataset as proof that an old finding disappeared.

## Local correction work orders

`export-corrections` combines an existing issue manifest and run findings into
JSON and Markdown for generator investigation:

```bash
records export-corrections --manifest ./records-github-findings.json \
  --findings ./artifacts/findings.json --evidence ./artifacts/evidence.json \
  --context ./correction-context.json --output ./artifacts/correction-orders
```

It needs no API key and makes no HTTP calls. `--evidence` and `--context` are
optional; missing historical basis, identities or run coverage remain explicit.
It preserves every selected identity, separates occurrences from resource bounds,
uses the shared correction catalogue, and retains dated issue history and source
candidates. Free finding diagnostics and payloads are excluded; context must
contain only operator-reviewed metadata. Existing output files are refused.

Exit 0 means the supplied export metadata is complete, not that a correction is
proved. Exit 2 retains an investigation packet with missing basis/run evidence;
exit 3 marks incomplete coverage, missing identities or an input/output error.

## Local issue proposals for human review

For new findings without an existing issue assignment, prepare complete
metadata, supply an offline response, then render checked drafts:

```bash
records prepare-issue-analysis --findings ./artifacts/findings.json \
  --evidence ./artifacts/evidence.json --manifest ./records-github-findings.json \
  --catalog ./known-issues.json --output ./artifacts/issue-analysis

records export-issue-proposals --findings ./artifacts/findings.json \
  --evidence ./artifacts/evidence.json --manifest ./records-github-findings.json \
  --catalog ./known-issues.json --response ./artifacts/analysis-response.json \
  --output ./artifacts/issue-drafts
```

These are offline commands: no API key, provider call or GitHub write. Every input
identity must be proposed or explicitly deferred. Original counts, paths and
known assignments are retained; possible causes and issue relationships remain
suggestions. A changed input invalidates the response digest. AI approval/count/
resolution fields are refused; all draft text still requires human judgment.

A catalog supplies dated issue states and candidate source paths; it does not
prove complete duplicate detection. Existing closed issues produce investigation
references, not automatically verified regressions. Drafts always require human
review before separate manual publication. Successful draft export exits 2;
invalid inputs or existing output files exit 3. The JSON and Markdown files are
created with owner-only permissions and never overwrite an existing packet.

## Review exported findings

`review-findings` checks that an operator's decisions cover every finding in a
complete grouped export. It binds the decisions and supporting JSON evidence to
their SHA-256 hashes and writes a local review in JSON and Markdown.

```bash
records review-findings --findings findings.json --evidence evidence.json \
  --decisions decisions.json --proof checks.json --output reviewed-findings
```

The decision file uses `schemaVersion: 1`, `sourceRunId`, `findingsSha256`,
`evidenceSha256`, and one `assessments` entry per finding identity. Confirmed
violations and rule defects require a supplied proof hash. Review outputs retain
the original identities and counts. A completed review exits 2.

## CI Example

```yaml
- name: FHIR local validation
  run: npx @records-fhir/cli validate-file ./fhir --format junit > fhir-validation.xml
```

```yaml
- name: Records release check
  run: |
    npx @records-fhir/cli release-check \
      --server-id "$RECORDS_SERVER_ID" \
      --use-baseline \
      --format junit \
      --evidence-output ./records-evidence.json \
      > release-check.xml
  env:
    RECORDS_API_URL: ${{ secrets.RECORDS_API_URL }}
    RECORDS_AUTH_TOKEN: ${{ secrets.RECORDS_RELEASE_CHECK_KEY }}
    RECORDS_SERVER_ID: ${{ secrets.RECORDS_SERVER_ID }}
```

## Global Options

| Option | Short | Description |
| --- | --- | --- |
| `--api-url <url>` | | Records API base URL |
| `--json` | `-j` | JSON output |
| `--quiet` | `-q` | Suppress non-essential output |
| `--verbose` | `-v` | Detailed output |
| `--no-color` | | Disable colored output |
| `--timeout <ms>` | | HTTP request timeout |
| `--auth-token <token>` | | Deprecated compatibility option; process-visible. Prefer `RECORDS_AUTH_TOKEN`. |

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

## License

Apache-2.0.
