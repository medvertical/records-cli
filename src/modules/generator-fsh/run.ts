import { compareProjectReports } from '@records-fhir/validation-types/workflows/fsh-project-review';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareGeneratedDefinitions, prepareProjectBasis, prepareProjectInputs } from './basis.js';
import { compileProject, inspectProjectCompiler, readInlineSourceMetadata } from './compiler.js';
import {
  boundedRead,
  inventory,
  inventoryHash,
  object,
  physicalDirectory,
  prepareSyntheticWorkspace,
  projectInventory,
  requireMemoryFilesystem,
  sha256,
} from './files.js';
import { inlineSourceIndex, investigationGroups, projectMember, sourceIndex, type ProjectMember } from './review.js';
import { engineFingerprint, PROJECT_ASPECTS, projectValidator, type ProjectValidation } from './validate.js';
import { withGeneratedProjectLease, type GeneratedProjectConsumer, type GeneratedProjectResource } from './handoff.js';

export interface ProjectOptions {
  project: string; compilerEntry: string; packageCache: string; scratchDirectory?: string;
  syntheticWorkspace?: boolean;
  sourcePaths?: boolean; timeoutMs?: number; signal?: AbortSignal; readbackDirectory?: string;
  onProgress?: (stage: string) => void;
  consumeGenerated?: GeneratedProjectConsumer;
}
export class ProjectExecutionFailure extends Error {
  constructor(readonly receipt: { phase: string; status: 'stopped' | 'failed'; reasonSha256: string; cleanupConfirmed: boolean;
    clinicalPayloadsStored: false; rawDiagnosticsStored: false; compiler?: Awaited<ReturnType<typeof compileProject>> }) {
    super('FSH project execution failed; inspect the metadata receipt');
  }
}
export interface ProjectReport {
  schema: 'records.fsh-project.v1'; stage: 'generated' | 'server-readback'; status: string; basisSha256: string;
  workflowSha256: string; workspaceMode: 'linux-tmpfs' | 'synthetic-temp-0700';
  aspects: readonly string[];
  projectDefinitions: { definitions: number; contentSha256: string };
  entityKeys: string[]; members: ProjectMember[]; inputSha256: string; compiledSha256: string;
  compiler: Awaited<ReturnType<typeof compileProject>>; compilerIdentity: Awaited<ReturnType<typeof inspectProjectCompiler>>;
  engine: Awaited<ReturnType<typeof engineFingerprint>>; packages: Awaited<ReturnType<typeof prepareProjectBasis>>['packages'];
  packageOverrides: Awaited<ReturnType<typeof prepareProjectBasis>>['overrides'];
  statistics: { resources: number; raw: number; effective: number; unmapped: number; validationCalls: number; reused: number; wallMs: number };
  groups: ReturnType<typeof investigationGroups>; inputsUnchanged: boolean; cleanupConfirmed: boolean;
  fullConformanceProven: false; populationDqaPerformed: false; generatorExecutionProven: false;
  clinicalPayloadsStored: false; rawDiagnosticsStored: false; serverWritesPerformed: false | 'caller-owned-unverified';
  handoff?: Awaited<ReturnType<typeof withGeneratedProjectLease>>;
}
type CompiledResource = GeneratedProjectResource;
let running = false;

function projectDeadline(started: number, timeoutMs: number, parent?: AbortSignal) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900_000) throw new Error('Timeout must be 1000..900000 milliseconds');
  const deadline = started + timeoutMs, controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, deadline - performance.now())); timer.unref();
  const signal = AbortSignal.any([controller.signal, ...(parent ? [parent] : [])]);
  return { deadline, signal, clear: () => clearTimeout(timer), checkDeadline: () => {
    if (signal.aborted || performance.now() >= deadline) throw new Error('Project stopped or exceeded its time limit');
  } };
}

async function readResources(directory: string): Promise<{ resources: CompiledResource[]; inventorySha256: string }> {
  const files = await inventory(directory, 24 * 1024 * 1024);
  const resources = [];
  for (const file of files) {
    if (!file.file.endsWith('.json') || file.file.includes('/')) throw new Error('Expected a flat JSON resource directory');
    const bytes = await boundedRead(path.join(directory, file.file));
    if (sha256(bytes) !== file.sha256) throw new Error('Resource source changed while reading');
    const resource = object(JSON.parse(bytes.toString('utf8')));
    if (typeof resource.resourceType !== 'string' || !/^[A-Z][A-Za-z]+$/.test(resource.resourceType)
      || typeof resource.id !== 'string' || !/^[A-Za-z0-9.-]{1,64}$/.test(resource.id)) throw new Error('Compiled resource identity missing');
    resources.push({ output: `${resource.resourceType}-${resource.id}.json`, bytesSha256: sha256(bytes), resource });
    if (resources.length > 64) throw new Error('Development project exceeds 64 resources; use a release cohort workflow');
  }
  if (!resources.length || new Set(resources.map(item => item.output)).size !== resources.length) throw new Error('Empty or duplicate resource selection');
  return { resources: resources.sort((a, b) => a.output.localeCompare(b.output)), inventorySha256: inventoryHash(files) };
}

function createWorkflowFingerprint() {
  const workflowRoot = path.dirname(fileURLToPath(import.meta.url));
  const reviewContract = fileURLToPath(import.meta.resolve('@records-fhir/validation-types/workflows/fsh-project-review'));
  return async () => sha256(JSON.stringify({ implementation: inventoryHash(await inventory(workflowRoot)),
    reviewContract: sha256(await boundedRead(reviewContract)) }));
}

async function prepareScratchDirectory(options: ProjectOptions): Promise<{
  scratch: string;
  workspaceMode: ProjectReport['workspaceMode'];
}> {
  if (options.syntheticWorkspace) {
    return { scratch: await prepareSyntheticWorkspace(options.scratchDirectory), workspaceMode: 'synthetic-temp-0700' };
  }
  if (!options.scratchDirectory) {
    throw new Error('Scratch directory is required unless --synthetic-workspace is enabled');
  }
  await requireMemoryFilesystem(options.scratchDirectory);
  return { scratch: await mkdtemp(path.join(options.scratchDirectory, 'records-fsh-')), workspaceMode: 'linux-tmpfs' };
}

async function loadValidationInputSets(
  scratch: string,
  generated: CompiledResource[],
  readbackDirectory?: string,
): Promise<{
  inputSets: Array<{ stage: ProjectReport['stage']; resources: CompiledResource[] }>;
  readbackInventorySha256?: string;
}> {
  const inputSets: Array<{ stage: ProjectReport['stage']; resources: CompiledResource[] }> = [{ stage: 'generated', resources: generated }];
  if (!readbackDirectory) return { inputSets };
  const snapshot = await readResources(await physicalDirectory(readbackDirectory));
  if (JSON.stringify(snapshot.resources.map(item => item.output)) !== JSON.stringify(generated.map(item => item.output))) {
    throw new Error('Readback resource membership differs from generated inputs');
  }
  inputSets.push({ stage: 'server-readback', resources: snapshot.resources });
  return { inputSets, readbackInventorySha256: snapshot.inventorySha256 };
}

/** The session cache is RAM-only and invalidates the entire reference context when any resource changes. */
export class FshProjectSession {
  private cache = new Map<string, ProjectValidation>();
  async run(options: ProjectOptions): Promise<ProjectReport[]> {
    if (running) throw new Error('Project validation sessions must run sequentially in a CLI process');
    running = true;
    let scratch: string | undefined;
    let validator: Awaited<ReturnType<typeof projectValidator>> | undefined;
    let phase = 'preflight';
    let failure: ProjectExecutionFailure | undefined;
    let compilerReceipt: Awaited<ReturnType<typeof compileProject>> | undefined;
    let timing: ReturnType<typeof projectDeadline> | undefined;
    const started = performance.now();
    try {
      timing = projectDeadline(started, options.timeoutMs ?? 120_000, options.signal);
      const { deadline, signal, checkDeadline } = timing;
      checkDeadline();
      const workspace = await prepareScratchDirectory(options);
      scratch = workspace.scratch;
      const workspaceMode = workspace.workspaceMode;
      await physicalDirectory(options.project); await physicalDirectory(options.packageCache);
      phase = 'runtime-and-package-basis';
      const compilerIdentity = await inspectProjectCompiler(options.compilerEntry);
      const engine = await engineFingerprint();
      const workflowFingerprint = createWorkflowFingerprint();
      const workflowSha256 = await workflowFingerprint();
      const { basis, inputs, project, lock } = await prepareProjectInputs(options.project, options.packageCache, scratch, checkDeadline);
      checkDeadline();
      phase = 'compiler';
      const compiler = await compileProject({ entry: options.compilerEntry, project, scratch,
        version: compilerIdentity.version, timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), signal,
        onBuild: () => options.onProgress?.('compiler-build') });
      compilerReceipt = compiler;
      if (!compiler.succeeded) throw new Error('SUSHI failed or produced no reliable compiler summary; logs were discarded');
      await basis.verifyUnchanged(true);
      phase = 'source-mapping';
      const index = sourceIndex(JSON.parse((await boundedRead(path.join(scratch, 'compiled/fsh-generated/data/fsh-index.json'))).toString('utf8')),
        inputs, options.sourcePaths === true);
      const { resources: generated } = await readResources(path.join(scratch, 'compiled/fsh-generated/resources'));
      const inline = inlineSourceIndex(await readInlineSourceMetadata({ entry: options.compilerEntry, project, scratch, signal }),
        index, inputs, options.sourcePaths === true, generated);
      const { inputSets, readbackInventorySha256 } = await loadValidationInputSets(scratch, generated, options.readbackDirectory);
      const packageStore = path.join(scratch, 'home/.fhir/packages');
      const definitions = await prepareGeneratedDefinitions(packageStore, generated.map(item => item.resource), basis.dependencies);
      phase = 'validation'; options.onProgress?.(phase);
      validator = await projectValidator(packageStore, definitions.dependencies);
      const basisSha256 = sha256(JSON.stringify({ compilerIdentity, engine, workflowSha256, packages: basis.packages, settings: validator.settings,
        projectDefinitions: definitions.receipt, configuration: basis.derivedConfigurationSha256, recordsLock: lock?.sha256 ?? null }));
      const reports: ProjectReport[] = [];
      for (const inputSet of inputSets) {
        const compiledSha256 = sha256(JSON.stringify(inputSet.resources.map(item => ({ output: item.output, sha256: item.bytesSha256 }))));
        const members: ProjectMember[] = [];
        let validationCalls = 0, reused = 0;
        for (const item of inputSet.resources) {
          checkDeadline();
          const key = sha256(`${options.project}\n${basisSha256}\n${inputSet.stage}\n${compiledSha256}\n${item.output}`);
          const cached = this.cache.get(key);
          const outcome = cached ?? await validator.validate(item.resource, signal);
          if (cached) reused++; else validationCalls++;
          if (this.cache.size >= 128) this.cache.clear();
          this.cache.set(key, outcome);
          members.push(...outcome.raw.map(issue => projectMember(issue, item.resource, item.output, index, false, inline)),
            ...outcome.effective.map(issue => projectMember(issue, item.resource, item.output, index, true, inline)));
        }
        const effective = members.filter(member => member.effective);
        reports.push({ schema: 'records.fsh-project.v1', stage: inputSet.stage,
          status: effective.some(member => ['error', 'fatal'].includes(member.severity)) ? 'findings' : effective.length ? 'review-needed' : 'checks-completed',
          basisSha256, workflowSha256, workspaceMode, aspects: PROJECT_ASPECTS, projectDefinitions: definitions.receipt,
          entityKeys: [...new Set(generated.map(item => index.get(item.output)?.entityKey ?? sha256(item.output)))].sort(), members,
          inputSha256: inventoryHash(inputs), compiledSha256, compiler, compilerIdentity, engine, packages: basis.packages,
          packageOverrides: basis.overrides, groups: investigationGroups(members), inputsUnchanged: false, cleanupConfirmed: false,
          statistics: { resources: inputSet.resources.length, raw: members.length - effective.length, effective: effective.length,
            unmapped: members.filter(member => !member.source).length, validationCalls, reused, wallMs: performance.now() - started },
          fullConformanceProven: false, populationDqaPerformed: false, generatorExecutionProven: false,
          clinicalPayloadsStored: false, rawDiagnosticsStored: false, serverWritesPerformed: false });
      }
      phase = 'integrity'; checkDeadline();
      const verifyIntegrity = async () => {
        await basis.verifyUnchanged(); await basis.verifyUnchanged(true); await definitions.verifyUnchanged();
        if (options.readbackDirectory && inventoryHash(await inventory(options.readbackDirectory, 24 * 1024 * 1024)) !== readbackInventorySha256) throw new Error('Readback source changed during validation');
        if (inventoryHash(await projectInventory(options.project)) !== inventoryHash(inputs)
          || (await inspectProjectCompiler(options.compilerEntry)).runtimeSha256 !== compilerIdentity.runtimeSha256
          || (await engineFingerprint()).contentSha256 !== engine.contentSha256
          || (await workflowFingerprint()) !== workflowSha256) throw new Error('Inputs or runtime changed during validation');
      };
      await verifyIntegrity();
      validator.close(); validator = undefined;
      if (options.consumeGenerated) {
        phase = 'generated-handoff'; options.onProgress?.(phase);
        const handoff = await withGeneratedProjectLease(generated, options.consumeGenerated, signal);
        for (const report of reports) { report.handoff = handoff; report.serverWritesPerformed = 'caller-owned-unverified'; }
        checkDeadline();
        phase = 'post-handoff-integrity';
        await verifyIntegrity();
      }
      phase = 'cleanup';
      await rm(scratch, { recursive: true }); scratch = undefined;
      for (const report of reports) { report.inputsUnchanged = true; report.cleanupConfirmed = true; }
      return reports;
    } catch (error) {
      this.cache.clear();
      failure = new ProjectExecutionFailure({ phase, status: options.signal?.aborted ? 'stopped' : 'failed',
        reasonSha256: sha256(error instanceof Error ? `${error.name}:${error.message}` : 'unknown'), cleanupConfirmed: false,
        clinicalPayloadsStored: false, rawDiagnosticsStored: false, ...(compilerReceipt ? { compiler: compilerReceipt } : {}) });
      throw failure;
    } finally {
      timing?.clear();
      try {
        validator?.close();
        if (scratch) await rm(scratch, { recursive: true, force: true });
        if (failure) failure.receipt.cleanupConfirmed = true;
      } finally { running = false; }
    }
  }
  clear(): void { this.cache.clear(); }
}

export function assessProjectReadback(generated: ProjectReport, readback: ProjectReport) {
  if (generated.stage !== 'generated' || readback.stage !== 'server-readback') throw new Error('Expected distinct producer and readback stages');
  return { ...compareProjectReports(generated, { ...readback, stage: 'generated' }),
    interpretation: 'stage-only-observation-not-root-cause', serverEnrichmentIsGeneratorDefect: false,
    generatedInputSha256: generated.compiledSha256, readbackInputSha256: readback.compiledSha256 };
}
