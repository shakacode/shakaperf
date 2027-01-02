/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../stage/stage-ids';
import { executionFixture } from './fixtures/execution';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AbTestDefinition } from 'shaka-shared';
import { buildAbTestsConfig } from '../../config';
import { loadAbTestsConfig, loadTests } from '../../config-loader';
import { createCompareCommand } from '../../compare/cli/program';
import { createAuditCommand } from '../../audit/program';
import { createPipeline } from '../pipeline';
import { inc } from 'semver';
import { shakaPerfVersion } from '../saved-result-version';
import { ArtifactStore } from '../artifact-store';
import type { ReportOutcome } from '../report';
import { runPipeline } from '../runner';
import { WorkerPool } from '../worker-pool';
import { mirrorCoverageToNycOutput } from '../../audit/stages/code_coverage/coverage-artifacts';
import { unitIdForTest } from '../unit-id';
import type { TestContext, StageCategory } from '../../stage/stage';

jest.mock('shaka-shared', () => ({
  ...jest.requireActual('shaka-shared'),
  // These engine fixtures use in-memory definitions rather than source files.
  readTestSource: jest.fn(() => 'abTest("Fixture", {}, async () => {});'),
}));

// These stages do no browser measurement and must not contend with real runs.
jest.mock('../measurement-lock', () => ({
  acquireMeasurementLock: async () => ({ release: () => {} }),
}));
jest.mock('../../config-loader', () => ({
  ...jest.requireActual('../../config-loader'),
  loadAbTestsConfig: jest.fn(),
  loadTests: jest.fn(),
}));
jest.mock('../../compare/compare-pipeline', () => ({
  comparePipelineMetadata: { description: 'Compare', categories: ['visreg', 'perf'], stages: [stageIds.visreg, stageIds.perf] },
  comparePipelineConfigFromAbTests: jest.fn(),
  createComparePipeline: () => mockPipeline('compare'),
}));
jest.mock('../../audit/pipeline', () => ({
  auditPipelineMetadata: { description: 'Audit', categories: ['audit', 'accessibility'], defaultCategories: ['audit', 'accessibility'], stages: [stageIds.audit, stageIds.accessibility] },
  createAuditPipeline: () => mockPipeline('audit'),
}));

const measured: string[] = [];
function mockPipeline(name: 'compare' | 'audit') {
  const categories: StageCategory[] = name === 'compare' ? ['visreg', 'perf'] : ['audit', 'accessibility'];
  return createPipeline({
    name, description: name,
    measurementSides: name === 'compare' ? ['control', 'experiment'] : ['experiment'],
    derivedResultsDirs: [{ stage: stageIds.codeCoverage, path: 'derived', unitFiles: (unitId) => [`${unitId}.json`] }],
    report: { reportLabel: name, renderHeaderUrls: () => null, testTargets: () => [] },
  }, (builder) => {
    const pool = builder.registerWorkerPool(1);
    for (const category of categories) {
      builder.runStage(pool, {
        name: category, category, label: category, description: category,
        measuresApplication: false,
        selfContainedReportStrip: {}, applies: () => true,
        run: async (ctx: TestContext) => {
          measured.push(`${ctx.test.name}:${ctx.viewport.label}:${category}`);
          await ctx.artifacts.writeFile('sample.txt', 'new');
          return { measurement: {}, metadata: {} };
        },
        renderArtifacts: () => null, machineReadableSummary: () => ({}),
      });
    }
    builder.waitForAllTasksFinishAndDispose(pool);
    builder.buildChips({ chipsForAllTests: (tests) => new Map(tests.map(({ test }) => [test, []])) });
    builder.buildSorts({ sortsForAllTests: () => new Map() });
  });
}

const definition = (name: string, viewports?: string[]): AbTestDefinition => ({
  name, file: '/tests/product.abtest.ts', line: 1, startingPath: '/', testTypes: null,
  testFn: async () => {},
  ...(viewports ? { config: { shared: { viewports } } } : {}),
} as AbTestDefinition);

const config = {
  shared: {
    controlURL: 'http://localhost:3030', experimentURL: 'http://localhost:3031',
    parallelism: 1, viewports: ['desktop', 'phone'],
    playwrightOptions: { browser: 'chromium', waitTimeout: 1000 },
    browserConsole: { failOn: [], allowList: [] },
  },
};

// Exercise both real command actions and the real runner/store/report boundary.
// Only expensive engines and discovery/config IO are replaced.
describe.each(['compare', 'audit'] as const)('%s --viewport', (command) => {
  let cwd: string;
  let oldCwd: string;
  let oldExitCode: typeof process.exitCode;
  let tests: AbTestDefinition[];
  let log: jest.SpyInstance;
  const stages = command === 'compare' ? [stageIds.visreg, stageIds.perf] : [stageIds.audit, stageIds.accessibility];
  const run = (...args: string[]) => (command === 'compare' ? createCompareCommand() : createAuditCommand())
    .exitOverride()
    .parseAsync(['--config', path.join(cwd, 'abtests.config.ts'), ...args], { from: 'user' });
  const store = () => new ArtifactStore(path.join(cwd, `${command}-results`));
  const report = () => {
    const html = fs.readFileSync(path.join(cwd, `${command}-results`, 'full-report.html'), 'utf8');
    return JSON.parse(html.match(/<script id="__shaka_report_data__" type="application\/json">([\s\S]*?)<\/script>/)![1]!);
  };
  const saved = () => tests.flatMap((test) => ['desktop', 'phone'].flatMap((vp) => stages.flatMap((stage) => {
    const file = path.join(store().unitDirForViewport(test, vp), `${stage}.json`);
    return fs.existsSync(file) ? [{ file, bytes: fs.readFileSync(file, 'utf8'), mtime: fs.statSync(file).mtimeMs }] : [];
  })));

  beforeEach(() => {
    oldExitCode = process.exitCode;
    oldCwd = process.cwd(); cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'viewport-command-'));
    process.chdir(cwd); measured.length = 0;
    tests = [definition('Product Detail'), definition('Desktop only', ['desktop'])];
    jest.mocked(loadAbTestsConfig).mockResolvedValue(config as never);
    jest.mocked(loadTests).mockImplementation(async (options) => options?.filter
      ? tests.filter((test) => new RegExp(options.filter!).test(test.name)) : tests);
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => { process.exitCode = oldExitCode; process.chdir(oldCwd); fs.rmSync(cwd, { recursive: true, force: true }); log.mockRestore(); });

  it('advertises the option and keeps the full matrix without it', async () => {
    expect((command === 'compare' ? createCompareCommand() : createAuditCommand()).helpInformation()).toContain('--viewport <label>');
    await run();
    expect(measured).toHaveLength(6);
    expect(measured.some((entry) => entry.startsWith('Desktop only:phone:'))).toBe(false);
  });

  it('saves results in --results-dir and leaves the default folder alone', async () => {
    await run('--results-dir', 'runs/first');
    expect(fs.existsSync(path.join(cwd, 'runs/first/report.json'))).toBe(true);
    expect(fs.existsSync(path.join(cwd, `${command}-results`))).toBe(false);
  });

  it('writes only report.json under --skip-html-report, and --report-only adds the HTML later', async () => {
    const results = path.join(cwd, `${command}-results`);
    const htmlFiles = () => fs.readdirSync(results).filter((file) => file.endsWith('.html')).sort();
    const reportHtml = () => JSON.parse(fs.readFileSync(path.join(results, 'report.json'), 'utf8')).meta.reportHtml;
    await run('--skip-html-report');
    expect(htmlFiles()).toEqual([]);
    expect(reportHtml()).toBeNull();
    await run('--report-only');
    expect(htmlFiles()).toEqual(['full-report.html', 'self-contained-performance-report.html']);
    expect(reportHtml()).toBe('self-contained-performance-report.html');
  });

  it('assembles a mixed results directory using only outcomes from the current minor release', async () => {
    await run('--skip-report');
    const dir = store().unitDirForViewport(tests[0]!, 'desktop');
    const compatible = path.join(dir, `${stages[0]}.json`);
    const incompatible = path.join(dir, `${stages[1]}.json`);
    const saved = JSON.parse(fs.readFileSync(compatible, 'utf8'));
    expect(saved.shakaPerfVersion).toBe(shakaPerfVersion);
    fs.writeFileSync(compatible, JSON.stringify({ ...saved, shakaPerfVersion: inc(shakaPerfVersion, 'patch') }));
    fs.writeFileSync(incompatible, JSON.stringify({ shakaPerfVersion: inc(shakaPerfVersion, 'minor'), unexpectedSchema: true }));
    fs.writeFileSync(path.join(dir, 'old.json'), JSON.stringify({ unexpectedSchema: true }));
    expect(store().readOutcome(tests[0]!, 'desktop', stages[1]!)).toBeNull();

    await run('--report-only');
    const row = report().tests.find((t: { name: string }) => t.name === tests[0]!.name);
    const desktop = row.outcomes.filter((o: ReportOutcome) => o.executionDetails.viewport.label === 'desktop');
    expect(desktop.map((o: ReportOutcome) => o.stage)).toEqual([stages[0]]);
    const machine = JSON.parse(fs.readFileSync(path.join(store().resultsRoot, 'report.json'), 'utf8'));
    expect(machine.shakaPerfVersion).toBe(shakaPerfVersion);
    expect(machine.tests.find((t: { id: string }) => t.id === path.basename(dir)).outcomes).toHaveLength(1);
  });

  it('merges only compatible shard errors in report-only mode', async () => {
    await run('--skip-report');
    const root = store().resultsRoot;
    const file = fs.readdirSync(root).find(name => name.startsWith('.shaka-engine-errors-'))!;
    expect(JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).shakaPerfVersion).toBe(shakaPerfVersion);
    const writeShard = (key: string, version: string | null) => fs.writeFileSync(
      path.join(root, `.shaka-engine-errors-${key}.json`),
      JSON.stringify({ shakaPerfVersion: version, engineErrors: [key] }),
    );
    writeShard('compatible', inc(shakaPerfVersion, 'patch'));
    writeShard('incompatible', inc(shakaPerfVersion, 'major'));

    await run('--report-only');
    expect(report().meta.errors).toEqual(['compatible']);
  });

  it.each(['desktop', 'phone'])('intersects %s with per-test declarations', async (label) => {
    await run('--viewport', label);
    expect(measured).toHaveLength(label === 'desktop' ? 4 : 2);
    expect(measured.every((entry) => entry.includes(`:${label}:`))).toBe(true);
    expect(fs.existsSync(store().unitDirForViewport(tests[1]!, 'phone'))).toBe(false);
  });

  it('accepts a custom label from the configured registry', async () => {
    tests = [definition('Custom')];
    const custom = buildAbTestsConfig(config as never);
    jest.mocked(loadAbTestsConfig).mockResolvedValue({
      ...custom,
      shared: { ...custom.shared, viewports: ['wide'], viewportDefinitions: [
        { ...custom.shared.viewportDefinitions[0]!, label: 'wide' },
      ] },
    });
    await run('--viewport', 'wide');
    expect(measured).toEqual(stages.map((stage) => `Custom:wide:${stage}`));
    await expect(run('--viewport', 'desktop')).rejects.toThrow('Valid labels: wide.');
  });

  if (command === 'compare') it('honors perf viewport restrictions separately from shared.viewports', async () => {
    tests = [{ ...definition('Split'), config: {
      shared: { viewports: ['desktop'] },
      perf: { viewports: ['phone'] },
    } }];
    await run('--viewport', 'phone');
    expect(measured).toEqual([`Split:phone:${stageIds.perf}`]);
    const skippedVisreg = store().readOutcome(tests[0]!, 'phone', stageIds.visreg);
    expect(skippedVisreg?.kind).toBe('skipped');
    if (skippedVisreg?.kind === 'skipped') {
      expect(skippedVisreg.reason).toBe('phone not in shared.viewports');
    }
    expect(fs.existsSync(store().unitDirForViewport(tests[0]!, 'desktop'))).toBe(false);

    measured.length = 0;
    await run('--viewport', 'desktop');
    expect(measured).toEqual([`Split:desktop:${stageIds.visreg}`]);
    const skippedPerf = store().readOutcome(tests[0]!, 'desktop', stageIds.perf);
    expect(skippedPerf?.kind).toBe('skipped');
    if (skippedPerf?.kind === 'skipped') {
      expect(skippedPerf.reason).toBe('desktop not in perf.viewports');
    }
  });

  it.each([{ args: [] }, { args: ['--report-only'] }])('rejects unknown labels with valid choices (%j)', async ({ args }) => {
    await expect(run(...args, '--viewport', 'unknown')).rejects.toThrow(/Unknown viewport "unknown".*Valid labels: desktop, tablet, phone/);
    expect(measured).toEqual([]);
    expect(fs.existsSync(store().resultsRoot)).toBe(false);
  });

  it('rejects a valid label when the selected test has no work, preserving saved results', async () => {
    await run(); const before = saved(); measured.length = 0;
    await expect(run('--filter', '^Desktop only$', '--viewport', 'phone')).rejects.toThrow(/matched no work.*desktop/);
    expect(measured).toEqual([]); expect(saved()).toEqual(before);
  });

  it('reports no work when every selected test opts out of the selected category', async () => {
    tests = [{ ...definition('Opt out'), testTypes: [stages[0]!] } as AbTestDefinition];
    await expect(run('--categories', stages[1]!, '--viewport', 'phone')).rejects.toThrow(/matched no work/);
    expect(fs.existsSync(store().resultsRoot)).toBe(false);
  });

  it('preserves unselected outcomes, artifacts and run IDs while remeasuring one test/viewport', async () => {
    await run(); const before = saved(); measured.length = 0;
    const phoneDir = store().artifactsDirForViewport(tests[0]!, 'phone');
    fs.writeFileSync(path.join(phoneDir, 'old-frame.txt'), 'stale');
    const desktopDir = store().artifactsDirForViewport(tests[0]!, 'desktop');
    fs.writeFileSync(path.join(desktopDir, 'sibling.txt'), 'keep');
    fs.mkdirSync(path.join(store().resultsRoot, 'derived'));
    fs.writeFileSync(path.join(store().resultsRoot, 'derived', 'sibling.txt'), 'keep');
    await run('--filter', '^Product Detail$', '--viewport', 'phone');
    expect(measured).toEqual(stages.map((stage) => `Product Detail:phone:${stage}`));
    expect(fs.readFileSync(path.join(phoneDir, 'old-frame.txt'), 'utf8')).toBe('stale');
    expect(fs.readFileSync(path.join(desktopDir, 'sibling.txt'), 'utf8')).toBe('keep');
    expect(fs.existsSync(path.join(store().resultsRoot, 'derived', 'sibling.txt'))).toBe(true);
    for (const entry of before) {
      const now = fs.readFileSync(entry.file, 'utf8');
      if (entry.file.startsWith(store().unitDirForViewport(tests[0]!, 'phone') + path.sep)) {
        expect(JSON.parse(now).executionDetails.runId).not.toBe(JSON.parse(entry.bytes).executionDetails.runId);
      } else {
        expect(now).toBe(entry.bytes); expect(fs.statSync(entry.file).mtimeMs).toBe(entry.mtime);
      }
    }
    const card = report().tests.find((test: { name: string }) => test.name === 'Product Detail');
    expect(new Set(card.outcomes.map((outcome: ReportOutcome) => outcome.executionDetails.runId)).size).toBe(2);
    expect(new Set(card.outcomes.map((outcome: ReportOutcome) => outcome.executionDetails.viewport.label))).toEqual(new Set(['desktop', 'phone']));
  });

  it('does not rewrite unselected viewport skip markers', async () => {
    await run(); const before = saved().filter((entry) => entry.file.includes('desktop'));
    await run('--viewport', 'phone', '--categories', stages[0]!);
    for (const entry of before) expect(fs.readFileSync(entry.file, 'utf8')).toBe(entry.bytes);
    expect(fs.existsSync(store().unitDirForViewport(tests[1]!, 'phone'))).toBe(false);
  });

  it.each([true, false])('keeps viewport errors separate and clears only the rerun scope (shard=%s)', async (skipReport) => {
    const dispose = WorkerPool.prototype.dispose;
    const failCleanup = jest.spyOn(WorkerPool.prototype, 'dispose').mockImplementationOnce(async function (this: WorkerPool) {
      await dispose.call(this);
      throw new Error('desktop cleanup failed');
    });
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await run('--skip-report', '--viewport', 'desktop');
      failCleanup.mockRestore();
      await run(...(skipReport ? ['--skip-report'] : []), '--viewport', 'phone');
      await run('--report-only');
      expect(report().meta.errors).toEqual([expect.stringContaining('desktop cleanup failed')]);
      expect(fs.readdirSync(store().resultsRoot).filter((file) => file.startsWith('.shaka-engine-errors-'))).toHaveLength(2);
      await run(...(skipReport ? ['--skip-report'] : []), '--viewport', 'desktop');
      await run('--report-only');
      expect(report().meta.errors).toEqual([]);
    } finally { failCleanup.mockRestore(); error.mockRestore(); }
  });

  it('clears obsolete cache files on a full run only when the owning stage is selected', async () => {
    const [owningStage, otherStage] = stages;
    const pipeline = {
      ...mockPipeline(command),
      derivedResultsDirs: [{ stage: owningStage!, path: 'derived', unitFiles: (id: string) => [`${id}.json`] }],
    };
    const cacheDir = path.join(store().resultsRoot, 'derived');
    fs.mkdirSync(cacheDir, { recursive: true });
    const obsoleteFile = path.join(cacheDir, 'deleted-test.json');
    fs.writeFileSync(obsoleteFile, '{}');

    const built = buildAbTestsConfig(config as never);
    const runtime = { config: built, controlURL: built.shared.controlURL, experimentURL: built.shared.experimentURL };
    await runPipeline(pipeline, { ...runtime, stages: otherStage! });
    expect(fs.existsSync(obsoleteFile)).toBe(true);
    await runPipeline(pipeline, { ...runtime, stages: owningStage! });
    expect(fs.existsSync(obsoleteFile)).toBe(false);
  });

  if (command === 'audit') it.each([false, true])('invalidates only measured coverage mirrors (explicit viewport=%s)', async (explicitViewport) => {
    const built = buildAbTestsConfig(config as never);
    const actual = jest.requireActual<typeof import('../../audit/pipeline')>('../../audit/pipeline');
    const pipeline = actual.createAuditPipeline({
      parallelism: 1,
      accessibility: { accessibility: built.audit.accessibility, playwrightOptions: built.shared.playwrightOptions },
      agentReadiness: { ...built.agentReadiness, playwrightOptions: built.shared.playwrightOptions },
    });
    const test = definition('Phone coverage', ['phone']);
    const rawCoverage = path.join(cwd, 'coverage.json');
    fs.writeFileSync(rawCoverage, JSON.stringify({ '/app.js': { s: { 0: 1 } } }));
    for (const label of ['desktop', 'phone']) {
      mirrorCoverageToNycOutput(rawCoverage, store().resultsRoot, unitIdForTest(test, label));
    }
    const mirror = (label: string) => path.join(store().resultsRoot, '.nyc_output', `${unitIdForTest(test, label)}.json`);
    const desktop = fs.readFileSync(mirror('desktop'), 'utf8');
    const desktopMtime = fs.statSync(mirror('desktop')).mtimeMs;
    const stage = pipeline.stages.find((stage) => stage.name === stageIds.codeCoverage)!;
    const failure = jest.spyOn(stage, 'run').mockRejectedValue(new Error('bundle is not instrumented'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const result = await runPipeline(pipeline, {
        config: built, tests: [test], controlURL: built.shared.controlURL, experimentURL: built.shared.experimentURL,
        categories: 'code_coverage', ...(explicitViewport ? { viewportsFilter: ['phone'], preserveOtherViewports: true } : {}), skipReport: explicitViewport,
      });
      expect(result.hasFailures).toBe(true);
      expect(store().readOutcome(test, 'phone', stageIds.codeCoverage)?.kind).toBe('error');
      expect(fs.existsSync(mirror('phone'))).toBe(false);
      expect(fs.readFileSync(mirror('desktop'), 'utf8')).toBe(desktop);
      expect(fs.statSync(mirror('desktop')).mtimeMs).toBe(desktopMtime);
    } finally { failure.mockRestore(); error.mockRestore(); }
  });

  if (command === 'audit') it.each([false, true])('prunes obsolete selected coverage mirrors while retaining the saved measurement (registry replaced=%s)', async (replaceRegistry) => {
    const built = buildAbTestsConfig(config as never);
    const narrowed = definition('Narrowed', ['desktop']);
    if (replaceRegistry) narrowed.config = { shared: {
      viewports: ['desktop'], viewportDefinitions: [built.shared.viewportDefinitions[0]!],
    } };
    const active = definition('Active');
    const actual = jest.requireActual<typeof import('../../audit/pipeline')>('../../audit/pipeline');
    const pipeline = actual.createAuditPipeline({
      parallelism: 1,
      accessibility: { accessibility: built.audit.accessibility, playwrightOptions: built.shared.playwrightOptions },
      agentReadiness: { ...built.agentReadiness, playwrightOptions: built.shared.playwrightOptions },
    });
    const coverage = path.join(cwd, 'coverage.json');
    fs.writeFileSync(coverage, JSON.stringify({ '/old.js': { s: { 0: 1 } } }));
    for (const test of [narrowed, active]) {
      for (const label of ['desktop', 'phone']) {
        mirrorCoverageToNycOutput(coverage, store().resultsRoot, unitIdForTest(test, label));
        store().writeOutcome(test, label, { ...executionFixture({ viewport: built.shared.viewportDefinitions.find(viewport => viewport.label === label)! }), kind: 'ok', stage: stageIds.codeCoverage });
      }
    }
    const mirrors = path.join(store().resultsRoot, '.nyc_output');
    const desktops = [narrowed, active].map((test) => {
      const file = path.join(mirrors, `${unitIdForTest(test, 'desktop')}.json`);
      return { file, bytes: fs.readFileSync(file, 'utf8'), mtime: fs.statSync(file).mtimeMs };
    });
    const stage = pipeline.stages.find((stage) => stage.name === stageIds.codeCoverage)!;
    const failure = jest.spyOn(stage, 'run').mockRejectedValue(new Error('bundle is not instrumented'));
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await runPipeline(pipeline, {
        config: built, tests: [narrowed, active], controlURL: built.shared.controlURL, experimentURL: built.shared.experimentURL,
        categories: 'code_coverage', viewportsFilter: ['phone'], preserveOtherViewports: true, skipReport: true,
      });
      expect(store().readOutcome(narrowed, 'phone', stageIds.codeCoverage)?.kind).toBe('ok');
      for (const test of [narrowed, active]) {
        expect(fs.existsSync(path.join(mirrors, `${unitIdForTest(test, 'phone')}.json`))).toBe(false);
      }
      for (const entry of desktops) {
        expect(fs.readFileSync(entry.file, 'utf8')).toBe(entry.bytes);
        expect(fs.statSync(entry.file).mtimeMs).toBe(entry.mtime);
      }
    } finally { failure.mockRestore(); error.mockRestore(); }
  });

  it('preserves other viewports for filter-only callers such as troubleshoot', async () => {
    await run();
    await runPipeline(mockPipeline(command), {
      config: buildAbTestsConfig(config as never), tests: [tests[0]!],
      controlURL: config.shared.controlURL, experimentURL: config.shared.experimentURL,
      viewportsFilter: ['phone'], skipReport: true,
    });
    expect(store().readOutcome(tests[0]!, 'desktop', stages[0]!)?.kind).toBe('ok');
    expect(store().readOutcome(tests[0]!, 'phone', stages[0]!)?.kind).toBe('ok');
  });

  it('ignores viewport selection for report-only contents, freshness and saved run IDs', async () => {
    await run(); const before = saved(); const cards = report().tests; measured.length = 0;
    await run('--report-only', '--filter', '^Desktop only$', '--viewport', 'phone');
    expect(measured).toEqual([]); expect(saved()).toEqual(before);
    expect(report().tests).toEqual(cards);
  });
});
