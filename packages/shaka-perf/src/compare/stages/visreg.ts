/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../stage/stage-ids';
import { createElement, Fragment } from 'react';
import type { VisregConfig } from '../../config';
import { ProblemSection } from '../../report-ui/sections';
import {
  emptyMachineReadableSummary,
  type Stage,
} from '../../stage/stage';
import type { AccessibilityCompareResult } from './accessibility';
import { AccessibilityCompareArtifactView } from './accessibility/report';
import { VisregArtifactView } from './visreg/report';

export interface ImageSize {
  w: number;
  h: number;
}

export interface VisregArtifact {
  selector: string;
  controlImage: string;
  experimentImage: string;
  diffImage: string | null;
  misMatchPercentage: number;
  diffPixels: number;
  threshold: number;
  /**
   * Bounding box of the first visual difference in the pixelmatch diff PNG,
   * in source-image pixels. Used by the report to crop control/experiment/diff
   * thumbnails to the same segment so the regression is visible at a glance.
   *
   * `controlImgH` / `experimentImgH` / `diffImgH` capture each source image's
   * natural height — pixelmatch's diff PNG is padded to `max(control, experiment)`,
   * so they can differ, and the CSS cropper needs the real per-image height
   * to position each image over the correct region.
   */
  diffBbox: {
    x: number;
    y: number;
    w: number;
    h: number;
    imgW: number;
    controlImgH: number;
    experimentImgH: number;
    diffImgH: number;
  } | null;
  /** Captured sizes in pixels; the saved WebP files can be smaller. */
  controlSize?: ImageSize;
  experimentSize?: ImageSize;
  diffSize?: ImageSize;
  /**
   * True when this comparison initially mismatched but a retry matched — the
   * test was visually flaky yet recovered. Drives the "Flaky (saved by
   * retries)" chip.
   */
  savedByRetries: boolean;
  /** Capture-and-compare rounds for this selector, including the first. */
  visualComparisonCount?: number;
  visualComparisonLimit?: number;
}

export interface VisregResult {
  screenshots: VisregArtifact[];
  /** null when `visreg.accessibility` is 'disabled'. */
  accessibility: AccessibilityCompareResult | null;
}

export interface VisregStageConfig
  extends Omit<VisregConfig, 'viewports' | 'screenshotQuality' | 'screenshotDownScale' | 'accessibility'> {
  readonly testPathPattern?: string | undefined;
}

export function createVisregStage(config: VisregStageConfig): Stage<VisregResult> {
  return {
    measuresApplication: true,
    name: stageIds.visreg,
    label: 'Visual Diff',
    category: 'visreg',
    description: 'Compare control vs experiment screenshots, and scan both pages with axe.',
    selfContainedReportStrip: {
      accessibility: {
        comparisonArtifactHref: true,
        control: { rawArtifactHref: true },
        experiment: { rawArtifactHref: true },
      },
    },
    applies() {
      return true;
    },
    async run(ctx, pool) {
      const runImpl = './visreg/run';
      const { runVisregUnit } = await import(/* @vite-ignore */ runImpl) as typeof import('./visreg/run');
      const comparisonCountsBySelector = new Map<string, number>();
      let visualComparisonRoundsStarted = 0;
      function incrementVisualRoundCounts(selectorKeysToCompareThisRound: readonly string[]): void {
        visualComparisonRoundsStarted++;
        for (const key of selectorKeysToCompareThisRound) {
          comparisonCountsBySelector.set(key, (comparisonCountsBySelector.get(key) ?? 0) + 1);
        }
        ctx.recordMeasurementOptions({ visualComparisonRoundsStarted });
      }
      const measurement = await pool.submit(
        () => runVisregUnit(ctx, config, comparisonCountsBySelector, incrementVisualRoundCounts),
        { key: ctx.testAndViewportId },
      );
      const { label, width, height } = ctx.viewport;
      return { measurement, metadata: { viewport: `${label} ${width} × ${height}` } };
    },
    renderArtifacts(measurements) {
      return createElement(
        Fragment,
        null,
        createElement(ProblemSection, { category: 'visreg' }, createElement(VisregArtifactView, { measurements })),
        createElement(ProblemSection, { category: 'accessibility' }, createElement(AccessibilityCompareArtifactView, {
          measurements: measurements.flatMap((entry) => (
            entry.measurement.accessibility ? [{ ...entry, measurement: entry.measurement.accessibility }] : []
          )),
        })),
      );
    },
    machineReadableSummary: emptyMachineReadableSummary,
  };
}
