/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import AxeBuilder from '@axe-core/playwright';
import type { AxeResults } from 'axe-core';
import sharp from 'sharp';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { setUpContextForNavigation } from '../../../pre-navigation';
import type { ArtifactPath } from '../../../pipeline/artifact-store';
import type { TestContext } from '../../../stage/stage';
import { captureFailureScreenshot } from '../../../stage/stage-failure';
import { runWithLastAnnotation } from '../../../test-annotation';
import { scanLandedOnBotWall } from '../../bot-wall';
import { waitForBotWallToClear } from '../../real-chrome';
import { deviceContextOptions } from '../../../device-identity';
import { launchStageBrowser, stageContextOptions } from '../../stage-browser';
import { resolvePlaywrightOptions, type PlaywrightOptions } from '../../../config';
import { normalizeViolation } from './artifacts';
import type { AccessibilityEffectiveConfig, AccessibilityStageConfig } from './config';
import type {
  AccessibilityNodeBounds,
  AccessibilityScreenshot,
  AccessibilityViolation,
} from './types';

type PageGotoOptions = NonNullable<Parameters<Page['goto']>[1]>;

interface AccessibilityFailureArtifacts {
  media?: ArtifactPath;
  screenshot?: AccessibilityScreenshot;
}

export class AccessibilityPageScanError extends Error {
  readonly artifacts: AccessibilityFailureArtifacts;

  constructor(
    readonly cause: unknown,
    artifacts: AccessibilityFailureArtifacts,
  ) {
    const message = cause instanceof Error
      ? cause.message
      : (typeof cause === 'string' ? cause : 'accessibility scan failed');
    super(message, { cause });
    this.name = 'AccessibilityPageScanError';
    this.artifacts = artifacts;
    if (cause instanceof Error && cause.stack) {
      this.stack = cause.stack;
    }
  }
}

export interface AccessibilityPageScanResult {
  url: string;
  screenshot: AccessibilityScreenshot;
  violations: AccessibilityViolation[];
  blocked: boolean;
  axeResults: AxeResults;
}

export interface AccessibilityPageScanOptions {
  url: string;
  isControl: boolean;
  /** What the test body sees, and whose `playwrightOptions` apply. */
  testType: 'visreg' | 'accessibility';
  screenshotFilename: string;
  captureFailure?: (input: {
    page: Page;
  }) => Promise<AccessibilityFailureArtifacts>;
}

export async function launchAccessibilityBrowser(
  config: AccessibilityStageConfig,
  headed = false,
): Promise<Browser> {
  return launchStageBrowser(config.playwrightOptions, headed);
}

export async function scanAccessibilityPage(
  ctx: TestContext,
  browser: Browser,
  effective: AccessibilityEffectiveConfig,
  config: AccessibilityStageConfig,
  options: AccessibilityPageScanOptions,
): Promise<AccessibilityPageScanResult> {
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  try {
    // The shared per-worker browser is LAUNCHED with the file-level options
    // (browser/args can't vary once it's up), but every context here is
    // fresh per scan — so the context/navigation/timeout options honour the
    // per-test effective config, consistent with beforeNavigate below. A test
    // that raises `shared.playwrightOptions.waitTimeout` or flips
    // `ignoreHTTPSErrors` therefore takes effect on its own a11y scan.
    const effectivePwOptions = resolvePlaywrightOptions(ctx.config, options.testType);
    context = await browser.newContext({
      ...stageContextOptions(ctx.viewport, effectivePwOptions),
      ...deviceContextOptions(
        ctx.viewport,
        browser.version?.(),
        config.playwrightOptions.browser === 'chromium',
      ),
    });
    // Clear state + run beforeNavigate on the context before the page is created.
    await setUpContextForNavigation({
      context,
      url: options.url,
      viewport: ctx.viewport,
      isControl: options.isControl,
      testType: options.testType,
      beforeNavigate: ctx.config.shared.beforeNavigate,
    });
    page = await context.newPage();
    // The one wait cap every Playwright engine respects (per-test effective).
    page.setDefaultTimeout(effectivePwOptions.waitTimeout);
    page.setDefaultNavigationTimeout(effectivePwOptions.waitTimeout);
    await navigateAccessibilityPage(page, context, ctx, effectivePwOptions, options);

    return await scanLoadedPage(ctx, page, effective, options);
  } catch (err) {
    const artifacts = page && options.captureFailure
      ? await options.captureFailure({ page }).catch(() => ({}))
      : {};
    throw new AccessibilityPageScanError(err, artifacts);
  } finally {
    await context?.close().catch(() => {});
  }
}

/** Scan a page that is already loaded and driven by the test body. */
export async function scanLoadedPage(
  ctx: TestContext,
  page: Page,
  effective: AccessibilityEffectiveConfig,
  options: Pick<AccessibilityPageScanOptions, 'url' | 'screenshotFilename'>,
): Promise<AccessibilityPageScanResult> {
  let builder = new AxeBuilder({ page });
  if (effective.includeRules && effective.includeRules.length > 0) {
    builder = builder.withRules(effective.includeRules);
  } else {
    if (effective.tags.length > 0) builder = builder.withTags(effective.tags);
    if (effective.disableRules.length > 0) builder = builder.disableRules(effective.disableRules);
  }

  const axeResults = await builder.analyze();
  const violations = axeResults.violations.map(normalizeViolation);
  await attachNodeBounds(page, violations);
  const screenshot = await captureAccessibilityScreenshot(
    ctx,
    page,
    options.screenshotFilename,
  );
  const probe = await page
    .evaluate(() => ({ title: document.title, html: document.documentElement.outerHTML.slice(0, 4000) }))
    .catch(() => ({ title: '', html: '' }));
  const blocked = scanLandedOnBotWall(probe, screenshot?.height, ctx.viewport.height);
  return {
    url: axeResults.url ?? options.url,
    screenshot,
    violations,
    blocked,
    axeResults,
  };
}

export async function captureAccessibilityScreenshot(
  ctx: TestContext,
  page: Page,
  filename: string,
): Promise<AccessibilityScreenshot> {
  const shot = await page.screenshot({
    type: 'png',
    fullPage: true,
    scale: 'css',
  });
  const imageHref = await ctx.artifacts.writeFile(filename, shot);
  const meta = await sharp(shot).metadata();
  const width = meta.width ?? ctx.viewport.width;
  const height = meta.height ?? ctx.viewport.height;
  return {
    width,
    height,
    imageHref,
  };
}

export async function captureAccessibilityScreenshotIfPossible(
  ctx: TestContext,
  page: Page,
  filename: string,
): Promise<AccessibilityScreenshot | undefined> {
  try {
    return await captureAccessibilityScreenshot(ctx, page, filename);
  } catch {
    return undefined;
  }
}

export async function captureAccessibilityFailureMedia(
  ctx: TestContext,
  page: Page,
  filename: string,
): Promise<ArtifactPath | undefined> {
  return captureFailureScreenshot(
    ctx.artifacts,
    () => page.screenshot({ type: 'png', fullPage: true }),
    filename,
  );
}

async function navigateAccessibilityPage(
  page: Page,
  context: BrowserContext,
  ctx: TestContext,
  playwrightOptions: PlaywrightOptions,
  options: AccessibilityPageScanOptions,
): Promise<void> {
  await page.goto(options.url, accessibilityGotoOptions(playwrightOptions));
  await waitForBotWallToClear(page);
  await runWithLastAnnotation((annotate) =>
    ctx.test.testFn({
      page,
      browserContext: context,
      isControl: options.isControl,
      scenario: ctx.test,
      viewport: ctx.viewport,
      testType: options.testType,
      annotate,
    }),
  );
}

function accessibilityGotoOptions(playwrightOptions: PlaywrightOptions): PageGotoOptions {
  const candidate = playwrightOptions.gotoParameters;
  if (candidate && typeof candidate === 'object') {
    return candidate as PageGotoOptions;
  }
  return {};
}

// Resolve every node's box in one in-page pass. The old per-node parallel
// locator.boundingBox() timed out under contention and returned no bounds.
async function attachNodeBounds(page: Page, violations: AccessibilityViolation[]): Promise<void> {
  const targets = violations.flatMap((violation) => violation.nodes.map((node) => node.target));
  if (targets.length === 0) return;
  let boxes: (AccessibilityNodeBounds | null)[];
  try {
    boxes = await page.evaluate((targetList): (AccessibilityNodeBounds | null)[] => {
      const sx = window.scrollX;
      const sy = window.scrollY;
      const r2 = (value: number): number => Math.round(value * 100) / 100;
      return targetList.map((target): AccessibilityNodeBounds | null => {
        // length > 1 = iframe descent; querySelector can't cross frames, so skip.
        if (!Array.isArray(target) || target.length !== 1) return null;
        const segment = target[0];
        // string[] segment = shadow-DOM path (pierce each open shadow root).
        const steps = typeof segment === 'string' ? [segment] : Array.isArray(segment) ? segment : [];
        let element: Element | null = null;
        let scope: Document | ShadowRoot = document;
        for (let i = 0; i < steps.length; i += 1) {
          const step = steps[i];
          if (!step) { element = null; break; }
          let found: Element | null = null;
          try { found = scope.querySelector(step); } catch { found = null; }
          if (!found) { element = null; break; }
          element = found;
          if (i < steps.length - 1) {
            // Intermediate step must descend a shadow root; if none, bail.
            if (!found.shadowRoot) { element = null; break; }
            scope = found.shadowRoot;
          }
        }
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return { x: r2(rect.x + sx), y: r2(rect.y + sy), width: r2(rect.width), height: r2(rect.height) };
      });
    }, targets);
  } catch {
    return;
  }
  let index = 0;
  for (const violation of violations) {
    for (const node of violation.nodes) {
      const bounds = boxes[index];
      index += 1;
      if (bounds) node.bounds = bounds;
    }
  }
}
