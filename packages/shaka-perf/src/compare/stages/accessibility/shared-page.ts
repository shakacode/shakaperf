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
      await keepHover(page);
      // Visreg leaves the page scrolled, which draws a sticky header over the content.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.evaluate(hideEmptyLayers);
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

/**
 * Scrolling moves the page from under the pointer, so a test that hovers a menu
 * would get its colors checked without the hover. Only Chromium can hold it.
 */
async function keepHover(page: Page): Promise<void> {
  if (page.context().browser()?.browserType().name() !== 'chromium') return;

  // Chrome holds the state for as long as the session lives: until the page closes.
  const session = await page.context().newCDPSession(page);
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  const { root } = await session.send('DOM.getDocument', { depth: 0 });
  const { nodeIds } = await session.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: ':hover' });
  await Promise.all(nodeIds.map((nodeId) => (
    session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
  )));
}

/**
 * axe gives up on the color of text under any other element, even one that
 * draws nothing. Material UI adds such a layer, its click ripple, to a button
 * the pointer leaves, which happens some time after the scroll. So this keeps
 * hiding them until the page closes. Runs in the page.
 */
export function hideEmptyLayers(): void {
  const drawsNothing = (layer: Element): boolean => {
    const style = getComputedStyle(layer);
    const borders = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
    return style.backgroundColor === 'rgba(0, 0, 0, 0)'
      && [style.backgroundImage, style.boxShadow, style.backdropFilter].every((value) => value === 'none')
      && borders.every((width) => parseFloat(width) === 0)
      && ['::before', '::after'].every((part) => getComputedStyle(layer, part).content === 'none');
  };
  const hide = (): void => {
    for (const layer of Array.from(document.querySelectorAll<HTMLElement>('div:empty, span:empty'))) {
      const { pointerEvents, position } = getComputedStyle(layer);
      if (pointerEvents === 'none' && position === 'absolute' && drawsNothing(layer)) {
        layer.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  };
  hide();
  new MutationObserver(hide).observe(document, { childList: true, subtree: true });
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
