import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Command } from 'commander';
import { registerReleaseCheckCommand } from '../../src/commands/release-check.js';
import { executeReleaseCheck } from '../../src/release-check.js';

vi.mock('../../src/release-check.js', () => ({
  executeReleaseCheck: vi.fn(async () => ({ exitCode: 0 })),
}));
vi.mock('../../src/config.js', () => ({
  resolveOptions: () => ({ authToken: 'records_test', json: true, quiet: true, noColor: true }),
}));
vi.mock('../../src/client.js', () => ({ RecordsClient: class {} }));

function parse(filters: string[]) {
  const program = new Command().exitOverride().configureOutput({ writeErr: () => undefined });
  registerReleaseCheckCommand(program);
  return program.parseAsync(['release-check', '--server-id', '7', ...filters.flatMap(value => ['--search-filter', value])], { from: 'user' });
}

describe('release-check search scope', () => {
  beforeEach(() => {
    vi.mocked(executeReleaseCheck).mockClear();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No HTTP during command wiring tests'); }));
  });
  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('passes quoted token filters and embedded equals signs without changing their values', async () => {
    await parse(['_tag=https://records.example/dataset|release-5', 'identifier=urn:release|a=b']);
    expect(executeReleaseCheck).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      serverId: 7,
      searchFilters: { _tag: 'https://records.example/dataset|release-5', identifier: 'urn:release|a=b' },
    }), expect.anything());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves an unfiltered run unchanged', async () => {
    await parse([]);
    expect(executeReleaseCheck).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ searchFilters: undefined }), expect.anything());
  });

  it.each([
    ['_tag=first', '_tag=second'], ['missing-equals'], ['_tag='], ['bad name=value'],
    ['__proto__=value'], ['constructor=value'], [`_tag=${'x'.repeat(4097)}`],
    Array.from({ length: 51 }, (_, index) => `filter${index}=value`),
  ])('rejects an ambiguous or invalid scope before starting a job: %j', async (...filters: string[]) => {
    await expect(parse(filters)).rejects.toMatchObject({ code: 'commander.invalidArgument' });
    expect(executeReleaseCheck).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
