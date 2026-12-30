/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { Page } from 'playwright-core';
import { scanLoadedPage, type AccessibilityPageScanResult } from '../../../audit/stages/accessibility/scan';
import type { TestContext } from '../../../stage/stage';
import type { AccessibilitySettings } from '../../../config';
import { effectiveAccessibilityConfig, type AccessibilityEffectiveConfig } from '../../../audit/stages/accessibility/config';
import { compareAccessibility } from './engine';
import type { AccessibilityCompareResult, AccessibilityCompareSide, AccessibilitySideScan } from './types';

export interface VisregPageScanner {
  /** Runs axe on the page visreg has just photographed. A later attempt replaces the scans of an earlier one. */
  inspectPage(page: Page, isControl: boolean): Promise<void>;
  compare(): Promise<AccessibilityCompareResult>;
}

export function createVisregPageScanner(ctx: TestContext, settings: AccessibilitySettings): VisregPageScanner {
  const effectiveConfig = effectiveAccessibilityConfig(settings);
  const scans: Partial<Record<AccessibilityCompareSide, AccessibilitySideScan>> = {};
  return {
    async inspectPage(page, isControl) {
      const side: AccessibilityCompareSide = isControl ? 'control' : 'experiment';
      // Visreg leaves the page scrolled, which draws a sticky header over the content.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      // axe waits on the page's own timers, which never fire while a test keeps the clock paused.
      await page.clock.resume();
      const result = await scanLoadedPage(ctx, page, effectiveConfig, {
        url: isControl ? ctx.controlURL : ctx.experimentURL,
        screenshotFilename: `${side}-accessibility-screenshot.png`,
      });
      scans[side] = await saveSideScan(ctx, effectiveConfig, side, result);
    },
    async compare() {
      const { control, experiment } = scans;
      if (!control || !experiment) throw new Error('visreg finished without an accessibility scan of both pages');
      return compareAccessibility(ctx, effectiveConfig, control, experiment);
    },
  };
}

async function saveSideScan(
  ctx: TestContext,
  effectiveConfig: AccessibilityEffectiveConfig,
  side: AccessibilityCompareSide,
  result: AccessibilityPageScanResult,
): Promise<AccessibilitySideScan> {
  const rawArtifactHref = await ctx.artifacts.writeJson(`${side}-accessibility-report.json`, {
    side,
    testName: ctx.test.name,
    url: result.url,
    blocked: result.blocked,
    effectiveConfig,
    axe: result.axeResults,
  });
  return {
    side,
    url: result.url,
    rawArtifactHref,
    screenshot: result.screenshot,
    violations: result.violations,
    blocked: result.blocked,
  };
}
