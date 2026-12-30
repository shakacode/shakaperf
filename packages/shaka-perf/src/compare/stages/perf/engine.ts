/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { PerformanceEngineResult, PerformanceSettings } from '../../../stage/performance-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import chalk from 'chalk';
import {
  createWorkerLighthouseSamplingPool,
  createLighthouseBenchmark,
  generateHtmlDiffs,
  writeAiAnalysisDiff,
  generateTimelineComparison,
  generateTimelinePreviewSvg,
  measureTest,
  writeReviewFrames,
  type Benchmark,
  type LighthouseBenchmarkOptions,
  type NavigationSample,
} from '../../../bench/core';
import { lhConfigForViewport } from '../../../bench/core/lighthouse-config';
import { parseProfile } from '../../../bench/core/timeline-comparison';
import {
  SIDE_BY_SIDE_FRAMES_FILENAME,
  buildSideBySideFrames,
  renderSideBySideFramesScript,
} from '../../../bench/core/side-by-side-frames';
import { resolvePlaywrightOptions } from '../../../config';
import type { Group } from '../../../pipeline/log-prefix-format';
import { formatWindowLabel, windowPlacementFor } from '../../../troubleshoot/window-placement';
import { perfCdpSlot } from '../../../troubleshoot/debug-session';
import { ensureLighthousePatchRegistered } from '../../../bench/core/patched-lighthouse/register-patch';
import { durationInSec, secondsToTime, timestamp, chalkScheme } from '../../../bench/cli/helpers/utils';
import { runAnalyze } from '../../../bench/cli/commands/compare/analyze';
import { runReport } from '../../../bench/cli/commands/compare/report';
import { readPerfArtifact } from './artifacts';
import type { TestContext } from '../../../stage/stage';
import type { WorkerPool } from '../../../pipeline/worker-pool';
import { StageFailureError, findFailureMediaName } from '../../../stage/stage-failure';
import type { PerfStageConfig } from './stage';
import type { PerfLowNoiseResult, PerfResult, PerfWarmupResult } from '../perf';

export async function runPerfEngineStage(
  ctx: TestContext,
  workerPool: WorkerPool,
  config: PerfStageConfig,
): Promise<PerformanceEngineResult<PerfResult | PerfLowNoiseResult | PerfWarmupResult>> {
  // The engine measures at ctx.viewport, so config.viewports is unused.
  const perfConfig = config;
  const artifactsDir = ctx.artifacts.dir;

  ensureLighthousePatchRegistered();
  // Per-test effective lighthouseConfig (config.perf.lighthouseConfig in an
  // abTest() applies to that test), not the file-level stage config.
  const lhConfig = lhConfigForViewport(ctx.viewport, ctx.config.perf.lighthouseConfig ?? perfConfig.lighthouseConfig);
  const pool = createWorkerLighthouseSamplingPool<NavigationSample>(workerPool, {
    samplingMode: perfConfig.samplingMode,
  });
  pool.onSampleStart = (_testKey, group, sampleIndex) => {
    console.log(
      chalk.dim('starting'),
      { group, sample: `sample-${sampleIndex}` },
    );
  };

  const benchmarkOptions: Omit<LighthouseBenchmarkOptions, 'targetUrl'> = {
    viewport: ctx.viewport,
    resultsFolder: artifactsDir,
    lhConfig,
    saveArtifacts: config.saveArtifacts,
    skipHtmlReport: ctx.runtime.skipHtmlReport,
    // Effective launch options (shared.playwrightOptions ← perf override ←
    // per-test config), with keep-open riding along.
    headed: ctx.runtime.headed,
    settleAfterTestMs: ctx.runtime.settleAfterTestMs,
    customMetrics: ctx.config.perf.customMetrics,
    playwrightOptions: {
      ...resolvePlaywrightOptions(ctx.config, 'perf'),
      ...(ctx.runtime.keepBrowserOpen ? { keepBrowserOpen: true } : {}),
    },
  };
  // Built in the parent, from the same helpers visreg uses, so all four windows match.
  const sideOptions = (group: Group): Partial<LighthouseBenchmarkOptions> =>
    ctx.runtime.keepBrowserOpen
      ? {
        windowLabel: formatWindowLabel('perf', ctx.test.name, ctx.viewport.label),
        windowPlacement: windowPlacementFor('perf', group, ctx.viewport),
        // This side's own Chrome, so its own endpoint.
        cdpPort: ctx.runtime.cdpPorts?.[perfCdpSlot(group)],
      }
      : {};
  const benchmarks = [
    createLighthouseBenchmark('control', ctx.test, {
      ...benchmarkOptions,
      ...sideOptions('control'),
      targetUrl: ctx.controlURL,
    }),
    createLighthouseBenchmark('experiment', ctx.test, {
      ...benchmarkOptions,
      ...sideOptions('experiment'),
      targetUrl: ctx.experimentURL,
    }),
  ];
  let settings: PerformanceSettings;
  try {
    settings = await runPerfPhase(ctx, benchmarks, pool, artifactsDir, config);
  } catch (err) {
    const message = (err as Error).message || String(err);
    console.error(chalk.red(`perf engine error: ${message}`));
    // Freeze on the failure path too: the normal freeze is the held gather, so
    // anything throwing BEFORE the hold would exit and take the browsers.
    if (ctx.runtime.keepBrowserOpen) await new Promise<never>(() => {});
    const mediaName = findFailureMediaName(err);
    if (mediaName) {
      // The Lighthouse worker wrote the media (a screenshot on the perf path)
      // directly into artifactsDir (== ctx.artifacts.dir). The stage exposes
      // only its report-relative path; self-contained report generation owns
      // inlining the bytes.
      throw new StageFailureError(err, {
        media: ctx.artifacts.pathFor(mediaName),
      });
    }
    throw err;
  }

  if (isWarmupConfig(config)) {
    return { measurement: {}, settings };
  }

  if (config.statisticalAnalysis) {
    const reportPath = path.join(artifactsDir, 'report.json');
    if (!fs.existsSync(reportPath)) {
      throw new Error(`perf did not produce report.json for ${ctx.viewport.label}`);
    }
  }
  const artifact = readPerfArtifact({
    artifacts: ctx.artifacts,
    saveArtifacts: config.saveArtifacts,
    statisticalAnalysis: config.statisticalAnalysis,
  });
  return { measurement: artifact, settings };
}

async function runPerfPhase(
  ctx: TestContext,
  benchmarks: Benchmark<NavigationSample>[],
  pool: ReturnType<typeof createWorkerLighthouseSamplingPool<NavigationSample>>,
  artifactsDir: string,
  config: PerfStageConfig,
): Promise<PerformanceSettings> {
  const startTime = config.statisticalAnalysis ? timestamp() : null;
  // The statistical stage samples the per-test effective count
  // (config.perf.numberOfMeasurements in an abTest() applies to that test);
  // warmup / low-noise stages keep their fixed stage-defined count (1).
  const numberOfMeasurements = config.statisticalAnalysis
    ? ctx.config.perf.numberOfMeasurements
    : config.numberOfMeasurements;
  ctx.recordMeasurementOptions({ numberOfMeasurements });
  const sampleGroups = await measureTest(
    benchmarks,
    numberOfMeasurements,
    pool,
    { testKey: perfSamplerKey(ctx.testAndViewportId, config) },
  );
  const firstSample = sampleGroups[0]?.samples[0];
  if (config.statisticalAnalysis && !firstSample) {
    throw new Error(
      `No measurements were collected.\nCONTROL: ${ctx.controlURL}\nEXPERIMENT: ${ctx.experimentURL}`,
    );
  }
  if (firstSample) {
    ctx.recordMeasurementOptions({ throttling: firstSample.measurementThrottling });
  }

  const results = sampleGroups.map(({ group, samples }) => ({
    group,
    set: group,
    samples,
    meta: samples.length > 0 ? samples[0].metadata : {},
  }));

  if (config.saveArtifacts) {
    // The timeline pass appends the frames-to-review section to both profile
    // summaries, so it has to run before those summaries are diffed.
    writeTimelineArtifacts(artifactsDir, ctx.runtime.skipHtmlReport);
    if (!ctx.runtime.skipHtmlReport) generateHtmlDiffs({ testResultsFolder: artifactsDir });
    writeAiAnalysisDiff(artifactsDir);
  }

  if (config.statisticalAnalysis) {
    const abMeasurementsPath = path.join(artifactsDir, 'ab-measurements.json');
    fs.writeFileSync(abMeasurementsPath, JSON.stringify(results));
    const actualMeasurements = results[0]?.samples.length ?? 0;
    await runAnalyze(abMeasurementsPath, {
      numberOfMeasurements: actualMeasurements,
      // Per-test effective thresholds, same as the sampling count above.
      regressionThreshold: ctx.config.perf.regressionThreshold,
      regressionThresholdStat: ctx.config.perf.regressionThresholdStat,
      pValueThreshold: ctx.config.perf.pValueThreshold,
      jsonReport: true,
      summaryMetadata: {
        testName: ctx.test.name,
        testFile: ctx.test.file ?? null,
        testLine: ctx.test.line,
        viewportLabel: ctx.viewport.label,
      },
    });
    if (config.saveArtifacts && !ctx.runtime.skipHtmlReport) {
      try {
        await runReport({
          resultsFolder: artifactsDir,
          pValueThreshold: ctx.config.perf.pValueThreshold,
        });
      } catch (err) {
        console.error(chalk.red(`Failed to generate bench HTML report for ${ctx.test.name}:`), err);
      }
    }
    if (startTime != null) {
      const duration = secondsToTime(durationInSec(timestamp(), startTime));
      console.log(
        `\n${chalkScheme.blackBgGreen(`    ${chalkScheme.white('SUCCESS')}    `)} ${actualMeasurements} measurements took ${duration}`,
      );
    }
  }
  return { numberOfMeasurements, measuredSideCount: benchmarks.length, throttling: firstSample?.measurementThrottling };
}

function isWarmupConfig(config: Pick<PerfStageConfig, 'saveArtifacts' | 'statisticalAnalysis'>): boolean {
  return !config.saveArtifacts && !config.statisticalAnalysis;
}

function perfSamplerKey(
  unitId: string,
  config: Pick<PerfStageConfig, 'saveArtifacts' | 'statisticalAnalysis'>,
): string {
  if (config.statisticalAnalysis) return `${unitId}:measurement`;
  if (config.saveArtifacts) return `${unitId}:artifacts`;
  return `${unitId}:warmup`;
}

function writeTimelineArtifacts(artifactsDir: string, skipHtmlReport = false): void {
  const controlProfile = path.join(artifactsDir, 'control_performance_profile.json');
  const experimentProfile = path.join(artifactsDir, 'experiment_performance_profile.json');
  if (!fs.existsSync(controlProfile) || !fs.existsSync(experimentProfile)) return;
  if (!skipHtmlReport) {
    generateTimelineComparison({
      controlProfilePath: controlProfile,
      experimentProfilePath: experimentProfile,
      outputPath: path.join(artifactsDir, 'timeline_comparison.html'),
    });
  }
  generateTimelinePreviewSvg({
    controlProfilePath: controlProfile,
    experimentProfilePath: experimentProfile,
    outputPath: path.join(artifactsDir, 'timeline_preview.svg'),
  });
  writeReviewFrames({
    controlProfilePath: controlProfile,
    experimentProfilePath: experimentProfile,
    artifactsDir,
  });
  fs.writeFileSync(
    path.join(artifactsDir, SIDE_BY_SIDE_FRAMES_FILENAME),
    renderSideBySideFramesScript(
      buildSideBySideFrames(parseProfile(controlProfile), parseProfile(experimentProfile)),
    ),
  );
}
