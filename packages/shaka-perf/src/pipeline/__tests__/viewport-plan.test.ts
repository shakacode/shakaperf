/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../stage/stage-ids';
import { executionFixture } from './fixtures/execution';
import type { AbTestDefinition } from 'shaka-shared';
import { buildAbTestsConfig } from '../../config';
import { persistedOutcomeInScope, viewportsForTestAcrossStages } from '../viewport-plan';
import type { Outcome } from '../outcome';
import type { Stage } from '../../stage/stage';

function makeTest(overrides: Partial<AbTestDefinition> = {}): AbTestDefinition {
  return {
    name: 'Test',
    file: '/tests/test.abtest.ts',
    line: 1,
    startingPath: '/',
    testTypes: null,
    testFn: async () => {},
    ...overrides,
  } as AbTestDefinition;
}

function makeStage(name: string, category: Stage['category']): Stage {
  return { name, category, measuresApplication: true } as Stage;
}

const okOutcome = (stage: string): Outcome => ({ ...executionFixture(), kind: 'ok', stage });
const skippedOutcome = (stage: string): Outcome => ({ ...executionFixture(), kind: 'skipped', stage, reason: 'r' });

// Default config: shared.viewports defaults to desktop + phone (with tablet
// also defined in shared.viewportDefinitions).
const config = buildAbTestsConfig({
  shared: { controlURL: 'http://localhost:3030', experimentURL: 'http://localhost:3031', parallelism: 1, playwrightOptions: { browser: 'chromium', waitTimeout: 60_000 }, browserConsole: { failOn: ['error', 'warn'], allowList: [] } },
});
const visregStage = makeStage(stageIds.visreg, 'visreg');
const perfStage = makeStage(stageIds.perf, 'perf');
const a11yStage = makeStage(stageIds.accessibility, 'accessibility');

describe('persistedOutcomeInScope', () => {
  it('keeps an outcome at a viewport the category runs at', () => {
    const test = makeTest();
    expect(persistedOutcomeInScope(test, config, visregStage, okOutcome(stageIds.visreg), 'desktop')).toBe(true);
  });

  it('drops a stale outcome at a viewport the per-test override no longer runs at', () => {
    // Repro: config.shared.viewports narrowed per-test, while a previous run
    // left visreg.json in the desktop/phone unit dirs.
    const test = makeTest({ config: { shared: { viewports: ['tablet'] } } });
    expect(persistedOutcomeInScope(test, config, visregStage, okOutcome(stageIds.visreg), 'desktop')).toBe(false);
    expect(persistedOutcomeInScope(test, config, visregStage, okOutcome(stageIds.visreg), 'tablet')).toBe(true);
  });

  it('drops a stale outcome for a category the test opted out of via testTypes', () => {
    const test = makeTest({ testTypes: ['visreg'] });
    expect(persistedOutcomeInScope(test, config, a11yStage, okOutcome(stageIds.accessibility), 'desktop')).toBe(false);
  });

  it('always keeps skip markers', () => {
    const test = makeTest({
      testTypes: ['visreg'],
      config: { shared: { viewports: ['tablet'] } },
    });
    expect(persistedOutcomeInScope(test, config, visregStage, skippedOutcome(stageIds.visreg), 'desktop')).toBe(true);
    expect(persistedOutcomeInScope(test, config, a11yStage, skippedOutcome(stageIds.accessibility), 'desktop')).toBe(true);
  });

  it('keeps outcomes for a stage the pipeline does not know', () => {
    const test = makeTest();
    expect(persistedOutcomeInScope(test, config, undefined, okOutcome('legacy-stage'), 'desktop')).toBe(true);
  });
});

describe('viewportsForTestAcrossStages', () => {
  const auditStage = makeStage(stageIds.audit, 'audit');
  const labels = (test: AbTestDefinition, stages: Stage[]) =>
    viewportsForTestAcrossStages(test, stages, config).map((viewport) => viewport.label);

  it('unions the viewports of every category the test runs', () => {
    const test = makeTest({ config: { perf: { viewports: ['tablet'] } } });
    expect(labels(test, [visregStage, perfStage]).sort()).toEqual(['desktop', 'phone', 'tablet']);
  });

  it('ignores viewports of a category the test opted out of via testTypes', () => {
    // Perf is opted out, so its phone viewport must not add a row.
    const test = makeTest({
      testTypes: ['visreg', 'audit'],
      config: { shared: { viewports: ['desktop'] }, perf: { viewports: ['phone'] } },
    });
    expect(labels(test, [auditStage, perfStage])).toEqual(['desktop']);
  });

  it('scans accessibility at shared.viewports even when perf overrides viewports', () => {
    const test = makeTest({
      testTypes: ['visreg', 'audit', 'accessibility', 'perf'],
      config: { shared: { viewports: ['phone'] }, perf: { viewports: ['desktop'] } },
    });
    expect(labels(test, [a11yStage])).toEqual(['phone']);
    expect(labels(test, [perfStage, a11yStage]).sort()).toEqual(['desktop', 'phone']);
  });
});
