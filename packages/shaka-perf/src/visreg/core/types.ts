/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { Page as PlaywrightPage, BrowserContext, Browser } from 'playwright';
import type { Viewport as SharedViewport } from 'shaka-shared';

export type { PlaywrightPage, BrowserContext, Browser };

/**
 * Runtime-only observation and failure handling supplied by the pipeline stage. It deliberately
 * stays outside the JSON bridge config so artifact ownership remains with the
 * framework that created the stage's ArtifactScope.
 */
export interface VisregRunRuntime {
  comparisonCountsBySelector: ReadonlyMap<string, number>;
  incrementVisualRoundCounts(selectorKeysToCompareThisRound: readonly string[]): void;
  captureFailure?: (
    err: unknown,
    page: PlaywrightPage,
    isControl: boolean,
  ) => Promise<unknown>;
  /** Reads each attempt's finished page, after its screenshots and console check. */
  inspectPage?: (page: PlaywrightPage, isControl: boolean) => Promise<void>;
  /** Leave a selector missing on either page out of the results instead of failing. */
  skipMissingSelectors?: boolean;
}

// ── Viewport ────────────────────────────────────────────────────────
// Extends shaka-shared so the same object survives the trip into
// TestFnContext (which the user's test function receives) without
// losing `formFactor` / `deviceScaleFactor`.
export interface Viewport extends SharedViewport {
  vIndex?: number;
}

// ── Scenario ────────────────────────────────────────────────────────
// Ready-waits, interactions, and DOM manipulation are the test body's job —
// the scenario carries no declarative fields for them.
export interface Scenario {
  label: string;
  url: string;
  referenceUrl?: string;

  // Selectors to capture
  selectors?: string[];

  // Comparison tuning is NOT carried on the scenario — it lives on the effective
  // `config.visreg` (file defaults + `test.config.visreg`), written into the
  // engine's bridge config by the compare stage.

  // Internal (set at runtime)
  sIndex?: number;
  _testFn?: (context: import('shaka-shared').TestFnContext) => Promise<void>;
  _testDef?: import('shaka-shared').AbTestDefinition;
}

// ── Engine Options (Playwright) ─────────────────────────────────────
// The engine-side launch-options shape (bridge-config JSON). Named
// `EnginePlaywrightOptions` to keep it distinct from the zod-inferred
// `PlaywrightOptions` in `src/config.ts` — same field, different types.
export interface EnginePlaywrightOptions {
  browser?: 'chromium' | 'firefox' | 'webkit';
  ignoreDefaultArgs?: string[];
  args?: string[];
  ignoreHTTPSErrors?: boolean;
  gotoParameters?: {
    waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
    timeout?: number;
    referer?: string;
  };
  waitTimeout?: number;
  [key: string]: any;
}

// ── Resemble Output Options ─────────────────────────────────────────
export interface ResembleOutputOptions {
  transparency?: number;
  ignoreAntialiasing?: boolean;
  usePreciseMatching?: boolean;
  [key: string]: any;
}

// ── Paths ───────────────────────────────────────────────────────────
export interface VisregPaths {
  /**
   * The one dir this invocation writes into — report.json, the moved PNGs, and
   * the accumulated frame subdirs all live beneath it. Required: the caller
   * (the compare stage) hands over the artifacts dir the framework resolved for
   * this unit, and reads the results back from it. The caller says WHERE; the
   * engine owns the layout underneath.
   */
  artifacts: string;
}

// ── User Config ───────────────────────────────────────────────────
// What the compare stage's bridge config carries: the zod `visreg` slice of
// `abtests.config.ts` plus the engine-plumbing fields the runner writes
// (`paths`, the async limits). The one exception is `scenarios`, which is
// never in the bridge config — it's built engine-side from the loaded
// `.abtest.ts` files (see `decorateConfigForTestFile`).
export interface VisregConfig {
  viewports: Viewport[];
  scenarios: Scenario[];
  paths?: VisregPaths;

  playwrightOptions?: EnginePlaywrightOptions;

  asyncCaptureLimit?: number;
  asyncCompareLimit?: number;

  mismatchThreshold?: number;
  resembleOutputOptions?: ResembleOutputOptions;

  compareRetries?: number;
  compareRetryDelay?: number;
  maxNumDiffPixels?: number;

  // compare
  comparePixelmatchThreshold?: number;

  /** Leave the browser and both contexts open when the unit ends, however it ends. */
  keepBrowserOpen?: boolean;
  /** Browser visibility from `--headed`; the engine's only source for it. */
  headed?: boolean;
}

/**
 * The slice of {@link VisregConfig} the browser/context/navigation helpers
 * actually read. Named so a caller outside the compare engine — the audit
 * pipeline's `code_coverage` stage — can drive the SAME setup without
 * synthesising a whole bridge config, and a `Pick` rather than its own
 * interface so it cannot drift from the config it is a subset of.
 */
export type EngineBrowserConfig =
  Pick<VisregConfig, 'playwrightOptions' | 'headed' | 'keepBrowserOpen'>;

// ── Runtime Config (internal, after makeConfig + extendConfig) ───────
export interface RuntimeConfig {
  args: Record<string, unknown>;
  projectPath: string;

  configFileName: string;
  /** `paths.artifacts` — the dir this invocation writes everything into. */
  unitArtifactsDir: string;
  /** `<unitArtifactsDir>/control_screenshots`. */
  controlScreenshotDir: string;
  /** `<unitArtifactsDir>/experiment_screenshots`. */
  experimentScreenshotDir: string;
  tempCompareConfigFileName: string;

  mismatchThreshold: number;
  resembleOutputOptions?: ResembleOutputOptions;
  asyncCompareLimit?: number;
  viewports: Viewport[];

  compareRetries: number;
  compareRetryDelay: number;
  maxNumDiffPixels: number;
}

// ── Decorated Compare Config (internal, used during compare) ─────
export interface DecoratedCompareConfig extends VisregConfig {
  env: RuntimeConfig;
  // The comparison-tuning values the compare stage writes into the bridge
  // config from the effective `config.visreg` (zod defaults + per-test merge
  // already applied), so the engine reads them straight.
  mismatchThreshold: number;
  maxNumDiffPixels: number;
  comparePixelmatchThreshold: number;
  configFileName: string;
  compareRetries: number;
  compareRetryDelay: number;
}

// ── Diff Result (from resemble.js comparison) ───────────────────────
export interface DiffResult {
  misMatchPercentage: number;
  rawMisMatchPercentage?: number;
  isSameDimensions: boolean;
  dimensionDifference?: { width: number; height: number };
  [key: string]: unknown;
}

// ── Test Pair ───────────────────────────────────────────────────────
export interface TestPair {
  reference: string;
  test: string;
  selector: string;
  fileName: string;
  label: string;
  mismatchThreshold: number;
  url: string;
  referenceUrl?: string;
  viewportLabel: string;
  diff?: DiffResult;
  refWhitePixelPercent?: number;
  testWhitePixelPercent?: number;
  refIsBottomSeventyPercentWhite?: boolean;
  testIsBottomSeventyPercentWhite?: boolean;
  diffImage?: string;
  pixelmatchDiffImage?: string;
  error?: string;
  /**
   * True when this comparison initially mismatched but a later retry matched —
   * i.e. the test was visually flaky yet recovered. Surfaced in the report as
   * the "Flaky (saved by retries)" chip.
   */
  savedByRetries?: boolean;
  /** Capture-and-compare attempts for this selector across worker invocations. */
  visualComparisonCount?: number;
  /** Maximum capture-and-compare rounds, including the first. */
  visualComparisonLimit?: number;
  status?: string;
  testFile?: string;
  testLine?: number;
}

// ── Compare Config ──────────────────────────────────────────────────
export interface CompareConfig {
  testPairs: TestPair[];
}

// ── Visreg Tools (injected into browser window) ──────────────────
export interface VisregTools {
  exists: (selector: string) => number;
  isVisible: (selector: string) => boolean;
}

// ── Engine Input Config ─────────────────────────────────────────────
// What the compare runner's engine-bridge writes into a temp `.js`
// file for the visreg engine to pick up. Structurally the `visreg`
// slice of the unified `abtests.config.ts` (from `shaka-perf/compare`)
// plus the engine-plumbing fields the runner writes (`paths`, the async
// limits). The bridge resolves `viewports` from label strings to the
// full definitions before writing, so the element type here is the
// engine's `Viewport`, not the slice's labels. This is an internal
// plumbing type — not a user-authored config.

// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { VisregConfig as _VisregConfigSlice } from '../../config';

export type VisregEngineInputConfig = Omit<Partial<_VisregConfigSlice>, 'viewports'> & {
  viewports?: Viewport[];
  paths?: VisregPaths;
  asyncCaptureLimit?: number;
  asyncCompareLimit?: number;
  // Engine plumbing, deliberately absent from `abtests.config.ts`: a config
  // that leaks browsers, or that sets visibility, is not committable.
  keepBrowserOpen?: boolean;
  headed?: boolean;
};
