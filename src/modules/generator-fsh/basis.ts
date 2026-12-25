import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseDocument, stringify } from 'yaml';
import { createFilesystemProfileSource } from '@records-fhir/validator';
import { boundedRead, inventory, inventoryHash, object, projectInventory, sha256, type FileReceipt } from './files.js';

const packageId = /^[a-z][a-z0-9.-]{1,127}$/;
const exactVersion = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
export function dependencyVersions(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(object(value)).map(([id, declared]) => {
    const version = typeof declared === 'string' ? declared : object(declared).version;
    if (!packageId.test(id) || typeof version !== 'string' || !exactVersion.test(version)) {
      throw new Error('Every package dependency needs an exact version; latest/current/ranges are unsupported');
    }
    return [id, version];
  }));
}
export function readProjectConfiguration(bytes: Buffer) {
  const document = parseDocument(bytes.toString('utf8'), { uniqueKeys: true });
  if (document.errors.length) throw new Error('Invalid or duplicate SUSHI configuration fields');
  const configuration = object(document.toJS({ maxAliasCount: 0 }));
  const version = configuration.fhirVersion;
  if (version !== '4.0.1' && !(Array.isArray(version) && version.length === 1 && version[0] === '4.0.1')) {
    throw new Error('The project workflow currently requires FHIR R4 4.0.1');
  }
  const dependencies = dependencyVersions(configuration.dependencies ?? {});
  dependencies['hl7.fhir.r4.core'] = '4.0.1';
  for (const id of ['hl7.fhir.uv.tools.r4', 'hl7.terminology.r4', 'hl7.fhir.uv.extensions.r4']) {
    if (!dependencies[id]) throw new Error(`Pin the implicit SUSHI dependency ${id} explicitly`);
  }
  if (configuration.parameters !== undefined || configuration.FSHOnly !== true) {
    throw new Error('Use FSHOnly: true without custom resource-directory parameters');
  }
  return { configuration, dependencies };
}
export interface PackageReceipt { id: string; version: string; contentSha256: string; files: number; bytes: number }
export async function prepareProjectBasis(cache: string, scratch: string, configurationBytes: Buffer, checkStop = () => {}) {
  const { configuration, dependencies } = readProjectConfiguration(configurationBytes);
  const direct = Object.assign(Object.create(null) as Record<string, string>, dependencies);
  const receipts: PackageReceipt[] = [];
  const overrides: Array<{ id: string; requested: string; selected: string }> = [];
  const pending = Object.entries(dependencies);
  const inventories = new Map<string, FileReceipt[]>();
  while (pending.length) {
    checkStop();
    const [id, requested] = pending.shift()!;
    const version = Object.hasOwn(direct, id) ? direct[id] : requested;
    if (requested !== version) overrides.push({ id, requested, selected: version });
    if (inventories.has(id)) {
      if (!Object.hasOwn(dependencies, id) || dependencies[id] !== version) throw new Error('Transitive package versions conflict without an explicit project pin');
      continue;
    }
    dependencies[id] = version;
    const root = path.join(cache, `${id}#${version}`, 'package');
    const files = await inventory(root);
    const manifest = object(JSON.parse((await boundedRead(path.join(root, 'package.json'), 1024 * 1024)).toString('utf8')));
    if (manifest.name !== id || manifest.version !== version) throw new Error('Package folder and manifest identity differ');
    inventories.set(id, files);
    pending.push(...Object.entries(dependencyVersions(manifest.dependencies ?? {})));
    const target = path.join(scratch, 'home/.fhir/packages', `${id}#${version}`, 'package');
    for (const file of files) {
      checkStop();
      const bytes = await boundedRead(path.join(root, file.file), 64 * 1024 * 1024);
      if (sha256(bytes) !== file.sha256) throw new Error('Package changed during copying');
      await mkdir(path.dirname(path.join(target, file.file)), { recursive: true, mode: 0o700 });
      await writeFile(path.join(target, file.file), bytes, { mode: 0o600, flag: 'wx' });
    }
    receipts.push({ id, version, contentSha256: inventoryHash(files), files: files.length,
      bytes: files.reduce((sum, file) => sum + file.bytes, 0) });
    if (receipts.length > 64 || receipts.reduce((sum, item) => sum + item.bytes, 0) > 512 * 1024 * 1024) {
      throw new Error('Dependency closure exceeds its bound');
    }
  }
  const derivedConfiguration = stringify({ ...configuration, dependencies: Object.fromEntries(Object.entries(dependencies).sort()) });
  return { packages: receipts.sort((a, b) => a.id.localeCompare(b.id)), dependencies, overrides,
    derivedConfiguration, derivedConfigurationSha256: sha256(derivedConfiguration),
    async verifyUnchanged(copied = false) {
      for (const receipt of receipts) {
        const files = await inventory(path.join(copied ? path.join(scratch, 'home/.fhir/packages') : cache, `${receipt.id}#${receipt.version}`, 'package'));
        if (inventoryHash(files) !== receipt.contentSha256) throw new Error('Package source changed during the project run');
      }
    } };
}

/** Own the clean-project and package contract together; callers never rewrite SUSHI settings themselves. */
export async function prepareProjectInputs(source: string, cache: string, scratch: string, checkStop: () => void) {
  const inputs = await projectInventory(source);
  const configuration = inputs.filter(file => /^sushi-config\.ya?ml$/.test(file.file));
  if (configuration.length !== 1 || !inputs.some(file => /^input\/fsh\/.+\.fsh$/.test(file.file))
    || inputs.some(file => !/^input\/fsh\/.+\.fsh$|^sushi-config\.ya?ml$|^\.records-lock\.json$/.test(file.file))) {
    throw new Error('Use a clean FSH-only project: one sushi-config, input/fsh and optional Records lock');
  }
  const basis = await prepareProjectBasis(cache, scratch, await boundedRead(path.join(source, configuration[0].file)), checkStop);
  const lock = inputs.find(file => file.file === '.records-lock.json');
  if (lock) {
    const content = object(JSON.parse((await boundedRead(path.join(source, lock.file))).toString('utf8')));
    const expected = basis.packages.map(item => `${item.id}#${item.version}`).sort();
    if (content.version !== 1 || content.algorithm !== 'community-standard-v1' || !Array.isArray(content.overrides)) throw new Error('Unsupported Records lock schema');
    if (Object.keys(object(content.pinnedCanonicals)).length || content.overrides.length) {
      throw new Error('Canonical overrides in a Records lock need the server resolver; the local project workflow cannot silently ignore them');
    }
    if (!Array.isArray(content.packages) || JSON.stringify([...content.packages].sort()) !== JSON.stringify(expected)) {
      throw new Error('Records lock package membership differs from the compiler dependency closure');
    }
  }
  const project = path.join(scratch, 'project');
  for (const file of inputs.filter(file => file.file.startsWith('input/fsh/'))) {
    checkStop();
    const bytes = await boundedRead(path.join(source, file.file));
    if (sha256(bytes) !== file.sha256) throw new Error('FSH input changed while copying');
    await mkdir(path.dirname(path.join(project, file.file)), { recursive: true, mode: 0o700 });
    await writeFile(path.join(project, file.file), bytes, { mode: 0o600, flag: 'wx' });
  }
  await writeFile(path.join(project, configuration[0].file), basis.derivedConfiguration, { mode: 0o600, flag: 'wx' });
  return { basis, inputs, project, lock };
}

export const PROJECT_DEFINITION_PACKAGE = 'records.fsh-project';
const definitionTypes = new Set(['StructureDefinition', 'ValueSet', 'CodeSystem', 'ConceptMap']);
export async function prepareGeneratedDefinitions(cache: string, resources: readonly Record<string, unknown>[], dependencies: Record<string, string>) {
  const definitions = resources.filter(resource => definitionTypes.has(String(resource.resourceType)));
  const canonicals = new Set<string>();
  const entries = definitions.map(resource => {
    if (typeof resource.url !== 'string' || resource.url.length > 2048 || canonicals.has(resource.url)) throw new Error('Ambiguous or missing project definition canonical');
    canonicals.add(resource.url);
    return { resource, bytes: JSON.stringify(resource), canonicalSha256: sha256(resource.url) };
  });
  const receipt = { definitions: entries.length,
    contentSha256: sha256(JSON.stringify(entries.map(entry => ({ canonical: entry.canonicalSha256, content: sha256(entry.bytes) }))
      .sort((a, b) => a.canonical.localeCompare(b.canonical)))) };
  if (!entries.length) return { receipt, dependencies, async verifyUnchanged() {} };
  const existing = createFilesystemProfileSource({ packageDirs: [cache], packageVersionPins: dependencies });
  for (const entry of entries.filter(entry => entry.resource.resourceType === 'StructureDefinition')) {
    if (await existing.findByUrl?.(String(entry.resource.url), 'R4')) throw new Error('Project profile canonical collides with an installed package');
  }
  // Reuse package-backed canonical context for generated profiles and terminology. No engine fork or second resolver.
  const folder = path.join(cache, `${PROJECT_DEFINITION_PACKAGE}#0.0.0`, 'package');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: PROJECT_DEFINITION_PACKAGE,
    version: '0.0.0', fhirVersions: ['4.0.1'], dependencies }), { flag: 'wx', mode: 0o600 });
  for (const entry of entries) {
    if (typeof entry.resource.id !== 'string' || !/^[A-Za-z0-9.-]{1,64}$/.test(entry.resource.id)) throw new Error('Project definition identity missing');
    await writeFile(path.join(folder, `${String(entry.resource.resourceType)}-${entry.resource.id}.json`), entry.bytes, { flag: 'wx', mode: 0o600 });
  }
  const expected = inventoryHash(await inventory(folder));
  return { receipt, dependencies: { ...dependencies, [PROJECT_DEFINITION_PACKAGE]: '0.0.0' }, async verifyUnchanged() {
    if (inventoryHash(await inventory(folder)) !== expected) throw new Error('Generated definition bytes changed during validation');
  } };
}
