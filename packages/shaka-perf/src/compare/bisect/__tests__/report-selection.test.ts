/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../../stage/stage-ids';
import type { BisectReportModel, BisectReportTarget } from '../report-model';
import { pipelineStagesForReport, type ReportStage } from '../../../pipeline/pipeline-artifacts';

type BisectSelection =
  | { kind: 'all' }
  | { kind: 'commit'; sha: string }
  | { kind: 'unresolved' }
  | { kind: 'invalid' };

interface SelectionHelpers {
  selectionTargetIds: (model: BisectReportModel, selection: BisectSelection) => Set<string>;
  selectionTestIds: (model: BisectReportModel, selection: BisectSelection) => Set<string>;
  selectionCategories: (
    model: BisectReportModel,
    selection: BisectSelection,
  ) => Set<BisectReportTarget['category']>;
  stageNamesForCategories: (
    stages: readonly ReportStage[],
    visibleStageNames: ReadonlySet<string>,
    categories: ReadonlySet<BisectReportTarget['category']>,
  ) => Set<string>;
}

const {
  selectionCategories,
  selectionTargetIds,
  selectionTestIds,
  stageNamesForCategories,
} = require('../../../../report-shell/src/bisect-selection') as SelectionHelpers;

function target(
  id: string,
  category: BisectReportTarget['category'],
  testId: string | null,
  status: BisectReportTarget['status'] = 'found',
): BisectReportTarget {
  return {
    id,
    category,
    testId,
    testFile: `tests/${id}.abtest.ts`,
    testName: id,
    viewport: 'desktop',
    subject: id,
    status,
  };
}

const targets = [
  target('visual-target', 'visreg', 'homepage-card'),
  target('perf-target', 'perf', 'product-card'),
  target('unmapped-target', 'accessibility', null),
  target('unresolved-target', 'perf', 'homepage-card', 'active'),
  target('invalid-target', 'accessibility', 'homepage-card', 'invalid'),
];

const model: BisectReportModel = {
  status: 'complete',
  goodSha: 'good',
  badSha: 'bad',
  generatedAt: '2026-07-13T00:00:00.000Z',
  repairs: [],
  repairApplications: [],
  commits: [
    {
      sha: 'visual',
      subject: 'change hero image',
      position: 0,
      measured: true,
      counts: { visreg: 1, perf: 0, accessibility: 0 },
      targetIds: ['visual-target'],
    },
    {
      sha: 'clean',
      subject: 'refresh copy',
      position: 1,
      measured: false,
      counts: { visreg: 0, perf: 0, accessibility: 0 },
      targetIds: [],
    },
    {
      sha: 'perf-only',
      subject: 'slow product page',
      position: 2,
      measured: true,
      counts: { visreg: 0, perf: 1, accessibility: 0 },
      targetIds: ['perf-target'],
    },
    {
      sha: 'bad',
      subject: 'ship regressions',
      position: 3,
      measured: true,
      counts: { visreg: 0, perf: 1, accessibility: 1 },
      targetIds: ['perf-target', 'unmapped-target'],
    },
  ],
  targets,
  targetsById: Object.fromEntries(targets.map((item) => [item.id, item])),
  views: {
    unresolved: { targetIds: ['unresolved-target'] },
    invalid: { targetIds: ['invalid-target'] },
  },
};

function expectSelection(
  selection: BisectSelection,
  expected: {
    targetIds: string[];
    testIds: string[];
    categories: BisectReportTarget['category'][];
  },
): void {
  expect([...selectionTargetIds(model, selection)]).toEqual(expected.targetIds);
  expect([...selectionTestIds(model, selection)]).toEqual(expected.testIds);
  expect([...selectionCategories(model, selection)]).toEqual(expected.categories);
}

describe('bisect report selection', () => {
  it('tells visual and accessibility regressions apart though visreg owns both stages', () => {
    const reportStages = pipelineStagesForReport('compare', comparePipelineConfig());
    const visible = new Set(reportStages.map((stage) => stage.name));

    expect([...stageNamesForCategories(reportStages, visible, new Set(['accessibility'] as const))])
      .toEqual([stageIds.accessibility]);
    expect([...stageNamesForCategories(reportStages, visible, new Set(['visreg'] as const))])
      .toEqual([stageIds.visreg]);
  });

  it('keeps both report stages owned by a perf commit category', () => {
    const reportStages = pipelineStagesForReport('compare', comparePipelineConfig())
      .filter((stage) => stage.name === stageIds.perf || stage.name === stageIds.perfLowNoise);
    const visibleStageNames = new Set(reportStages.map((stage) => stage.name));
    const categories = selectionCategories(model, { kind: 'commit', sha: 'perf-only' });

    expect([...stageNamesForCategories(reportStages, visibleStageNames, categories)])
      .toEqual(['perf', 'perf-low-noise']);
  });

  it('derives every found target, mapped card, and category for all regressions', () => {
    expectSelection(
      { kind: 'all' },
      {
        targetIds: ['visual-target', 'perf-target', 'unmapped-target'],
        testIds: ['homepage-card', 'product-card'],
        categories: ['visreg', 'perf', 'accessibility'],
      },
    );
  });

  it('selects only the visual target, card, and category for a visual commit', () => {
    expectSelection(
      { kind: 'commit', sha: 'visual' },
      {
        targetIds: ['visual-target'],
        testIds: ['homepage-card'],
        categories: ['visreg'],
      },
    );
  });

  it('keeps a clean commit selection explicitly empty', () => {
    expectSelection(
      { kind: 'commit', sha: 'clean' },
      { targetIds: [], testIds: [], categories: [] },
    );
  });

  it.each([
    {
      selection: { kind: 'unresolved' } as const,
      targetIds: ['unresolved-target'],
      testIds: ['homepage-card'],
      categories: ['perf'] as BisectReportTarget['category'][],
    },
    {
      selection: { kind: 'invalid' } as const,
      targetIds: ['invalid-target'],
      testIds: ['homepage-card'],
      categories: ['accessibility'] as BisectReportTarget['category'][],
    },
  ])('returns the exact target set for $selection.kind', ({ selection, targetIds, testIds, categories }) => {
    expectSelection(selection, { targetIds, testIds, categories });
  });
});

function comparePipelineConfig() {
  return {
    parallelism: 1,
    visregMismatchThreshold: 0.1,
    visregMaxNumDiffPixels: 50,
    visregComparePixelmatchThreshold: 0.1,
    visregEngineOptions: {},
    visregCompareRetries: 0,
    visregCompareRetryDelay: 0,
    perfNumberOfMeasurements: 1,
    perfRegressionThreshold: 0.1,
    perfPValueThreshold: 0.05,
    perfRegressionThresholdStat: 'estimator' as const,
    perfSamplingMode: 'simultaneous' as const,
  };
}
