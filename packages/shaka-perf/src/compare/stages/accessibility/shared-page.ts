/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Page } from 'playwright-core';
import type { AccessibilityEffectiveConfig } from '../../../audit/stages/accessibility/config';
import { scanLoadedPage, type AccessibilityPageScanResult } from '../../../audit/stages/accessibility/scan';
import { isRealChromeEnabled } from '../../../audit/real-chrome';
import { stageIds } from '../../../stage/stage-ids';
import type { TestContext } from '../../../stage/stage';
import type { AccessibilityCompareSide, AccessibilitySideScan } from './types';

const SHARED_PAGE_SCAN_FILENAME = 'visreg-page-scan.json';

export interface SharedPageScan {
  control: AccessibilitySideScan;
  experiment: AccessibilitySideScan;
}

export function effectiveAccessibilityConfig(ctx: TestContext): AccessibilityEffectiveConfig {
  const { tags, disableRules, includeRules } = ctx.config.accessibility;
  return { tags, disableRules, includeRules: includeRules ?? null };
}

/**
 * The visreg engine's page inspector: runs axe on the page visreg has just
 * photographed and saves both sides where the accessibility stage looks for
 * them. Visreg calls it on every attempt, and the last attempt's scans stay.
 * Undefined when that stage has no work here. A failed scan never fails
 * visreg: nothing is saved, so the accessibility stage loads its own page.
 */
export function scanVisregPageForAccessibility(
  ctx: TestContext,
): ((page: Page, isControl: boolean) => Promise<void>) | undefined {
  if (!accessibilityRunsHere(ctx)) return undefined;
  const scanCtx: TestContext = { ...ctx, artifacts: ctx.priorStageArtifactScope(stageIds.accessibility) };
  const scans: Partial<SharedPageScan> = {};
  const attempts = { control: 0, experiment: 0 };
  return async (page, isControl) => {
    const side: AccessibilityCompareSide = isControl ? 'control' : 'experiment';
    attempts[side] += 1;
    delete scans[side];
    try {
      await fs.rm(path.join(scanCtx.artifacts.dir, SHARED_PAGE_SCAN_FILENAME), { force: true });
      // Visreg leaves the page scrolled, which draws a sticky header over the content.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      const result = await scanLoadedPage(scanCtx, page, effectiveAccessibilityConfig(ctx), {
        url: isControl ? ctx.controlURL : ctx.experimentURL,
        screenshotFilename: `${side}-accessibility-screenshot.png`,
      });
      scans[side] = await saveSideScan(scanCtx, side, result);
      if (scans.control && scans.experiment && attempts.control === attempts.experiment) {
        await scanCtx.artifacts.writeJson(SHARED_PAGE_SCAN_FILENAME, scans);
      }
    } catch (err) {
      console.warn(`accessibility scan of the visreg page failed, the accessibility stage will load its own: ${(err as Error).message}`);
    }
  };
}

export async function readSharedPageScan(ctx: TestContext): Promise<SharedPageScan | undefined> {
  try {
    return JSON.parse(
      await fs.readFile(path.join(ctx.artifacts.dir, SHARED_PAGE_SCAN_FILENAME), 'utf8'),
    ) as SharedPageScan;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

export async function saveSideScan(
  ctx: TestContext,
  side: AccessibilityCompareSide,
  result: AccessibilityPageScanResult,
): Promise<AccessibilitySideScan> {
  const rawArtifactHref = await ctx.artifacts.writeJson(`${side}-accessibility-report.json`, {
    side,
    testName: ctx.test.name,
    url: result.url,
    blocked: result.blocked,
    effectiveConfig: effectiveAccessibilityConfig(ctx),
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

function accessibilityRunsHere(ctx: TestContext): boolean {
  // Visreg never launches the real Chrome that mode asks for, so its page may be a bot wall.
  if (isRealChromeEnabled()) return false;
  return ctx.runtime.selectedStages.includes(stageIds.accessibility);
}
