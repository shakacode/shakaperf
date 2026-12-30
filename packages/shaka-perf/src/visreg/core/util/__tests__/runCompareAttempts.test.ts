/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PNG } from 'pngjs';

// The real implementations pull in Playwright; the loop takes them as injected
// deps, so stub the module-load defaults out — every test passes its own fakes.
jest.mock('../preparePage', () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock('../createComparisonSide', () => ({ createComparisonSide: jest.fn() }));
// The attempt loop rebuilds the test's effective config (mandatory
// abtests.config.ts — the real loader THROWS without one, and these tests run
// configless by design). `mock`-prefixed: jest hoists the factory above this.
const mockEffectiveConfig = {
  shared: {
    browserConsole: { failOn: ['error', 'warn'] as ('error' | 'warn')[], allowList: [] as string[] },
  },
};
jest.mock('../../../../effective-config', () => ({
  reconstructEffectiveConfig: jest.fn(async () => mockEffectiveConfig),
}));

import { runCompareAttempts, type CompareAttemptsDeps, type CompareSelectorOutcome } from '../runCompareAttempts';
import { ScreenshotPool } from '../screenshotPool';
import { installConsoleCapture } from '../../../../browser-console';
import type { DecoratedCompareConfig, Scenario, Viewport, Browser } from '../../types';

interface ConsoleBySide { control?: string; experiment?: string }

// Solid-colour PNG; `dirtyPixels` flips the first N pixels to white so two
// otherwise-identical frames differ by a controllable number of pixels.
function png(rgb: [number, number, number], dirtyPixels = 0): Buffer {
  const image = new PNG({ width: 4, height: 4 });
  for (let i = 0; i < 16; i++) {
    const o = i * 4;
    const dirty = i < dirtyPixels;
    image.data[o] = dirty ? 255 : rgb[0];
    image.data[o + 1] = dirty ? 255 : rgb[1];
    image.data[o + 2] = dirty ? 255 : rgb[2];
    image.data[o + 3] = 255;
  }
  return PNG.sync.write(image);
}

const RED: [number, number, number] = [255, 0, 0];
const BLUE: [number, number, number] = [0, 0, 255];
const GREEN: [number, number, number] = [0, 255, 0];

type Produce = (attempt: number, side: 'ref' | 'test') => Buffer | null;

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'visreg-attempts-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function makeConfig(overrides: Partial<Record<string, unknown>> = {}): DecoratedCompareConfig {
  return {
    env: {
      controlScreenshotDir: path.join(root, 'control_screenshots'),
      experimentScreenshotDir: path.join(root, 'experiment_screenshots'),
    },
    compareRetries: 2,
    compareRetryDelay: 10,
    maxNumDiffPixels: 0,
    mismatchThreshold: 0.1,
    comparePixelmatchThreshold: 0.1,
    ...overrides,
  } as unknown as DecoratedCompareConfig;
}

/**
 * Fakes for the injected deps. `captureScreenshot` is called ref-then-test per
 * attempt for the single 'document' selector, so call index N maps to
 * attempt=floor(N/2), side=even?ref:test.
 */
function makeDeps(produce: Produce, consoleBySide: ConsoleBySide = {}) {
  let captureCalls = 0;
  let created = 0;
  let disposed = 0;
  const sleeps: number[] = [];

  const createSide = jest.fn(async () => {
    // Sides are built control-then-experiment within an attempt, so evens are control.
    const isControl = created % 2 === 0;
    created++;
    let onConsole: ((message: unknown) => void) | undefined;
    const context = {
      on: (event: string, handler: (message: unknown) => void) => {
        if (event === 'console') onConsole = handler;
      },
    } as never;
    installConsoleCapture(context, mockEffectiveConfig.shared.browserConsole, 'side');
    const text = isControl ? consoleBySide.control : consoleBySide.experiment;
    if (text) onConsole?.({ type: () => 'error', text: () => text, location: () => ({ url: '' }) });
    return { page: {} as never, context, dispose: async () => { disposed++; } };
  });
  const preparePage = jest.fn(async () => {});
  const captureScreenshot = jest.fn(async () => {
    const idx = captureCalls++;
    return produce(Math.floor(idx / 2), idx % 2 === 0 ? 'ref' : 'test');
  });

  const deps: CompareAttemptsDeps = {
    incrementVisualRoundCounts: jest.fn(),
    captureScreenshot,
    createSide,
    preparePage,
    sleep: async (ms: number) => { sleeps.push(ms); },
  };
  return { deps, sleeps, createSide, counts: () => ({ created, disposed, captureCalls }) };
}

function run(deps: CompareAttemptsDeps, config: DecoratedCompareConfig, selectors?: string[]): Promise<CompareSelectorOutcome[]> {
  const scenario = { label: 'S', url: 'http://x/test', referenceUrl: 'http://x/ref', selectors } as unknown as Scenario;
  const viewport = { label: 'desktop', vIndex: 0 } as unknown as Viewport;
  return runCompareAttempts(deps, {
    browser: {} as unknown as Browser,
    config, viewport, scenario,
    scenarioLabelSafe: 'S',
    pixelmatchThreshold: 0.1,
  });
}

it('attempt 0 clean match: passes without retrying, not flagged saved-by-retries', async () => {
  const { deps, sleeps, counts } = makeDeps(() => png(BLUE));
  const outcomes = await run(deps, makeConfig());

  expect(outcomes).toHaveLength(1);
  expect(outcomes[0].result.pass).toBe(true);
  expect(outcomes[0].savedByRetries).toBe(false);
  expect(deps.incrementVisualRoundCounts).toHaveBeenCalledTimes(1);
  // One attempt only: two fresh sides built and torn down, no backoff sleeps.
  expect(counts()).toEqual({ created: 2, disposed: 2, captureCalls: 2 });
  expect(sleeps).toEqual([]);
});

it('hands every attempt\'s pages to inspectPage', async () => {
  const { deps } = makeDeps((attempt, side) =>
    attempt === 0 ? png(side === 'ref' ? RED : BLUE) : png(GREEN));
  const inspectPage = jest.fn(async () => {});
  await run({ ...deps, inspectPage }, makeConfig());

  expect(inspectPage.mock.calls.map((call: unknown[]) => call[1]).sort()).toEqual([false, false, true, true]);
});

it('mismatch then match on retry: passes and is flagged saved-by-retries', async () => {
  const { deps, sleeps, counts } = makeDeps((attempt, side) =>
    attempt === 0 ? png(side === 'ref' ? RED : BLUE) : png(GREEN));
  const outcomes = await run(deps, makeConfig());

  expect(outcomes[0].result.pass).toBe(true);
  expect(outcomes[0].savedByRetries).toBe(true);
  expect(deps.incrementVisualRoundCounts).toHaveBeenCalledTimes(2);
  // Two attempts, each with its OWN fresh pair (created === disposed === 4).
  expect(counts()).toMatchObject({ created: 4, disposed: 4 });
  expect(sleeps).toEqual([10]); // one backoff before the single retry
});

it('keeps a clean selector at one attempt while another selector retries', async () => {
  const { deps } = makeDeps(() => png(BLUE));
  let changedCaptures = 0;
  deps.captureScreenshot = async (_page, selector) => {
    if (selector === '.clean') return png(GREEN);
    const capture = changedCaptures++;
    // Both sides capture once per attempt. Vary the image on each retry.
    return png(capture % 2 === 0 ? RED : BLUE, Math.floor(capture / 2) + 1);
  };
  const outcomes = await run(deps, makeConfig({ compareRetries: 2 }), ['.clean', '.changed']);
  const [clean, changed] = outcomes;
  expect(deps.incrementVisualRoundCounts).toHaveBeenNthCalledWith(1, [clean.testPair.test, changed.testPair.test]);
  expect(deps.incrementVisualRoundCounts).toHaveBeenNthCalledWith(2, [changed.testPair.test]);
  expect(deps.incrementVisualRoundCounts).toHaveBeenNthCalledWith(3, [changed.testPair.test]);
});

it('resumes pending selectors after a worker failure without recapturing a matched selector', async () => {
  const { deps } = makeDeps(() => png(BLUE));
  let changedCaptures = 0;
  deps.captureScreenshot = async (_page, selector) => {
    if (selector === '.clean') return png(GREEN);
    if (++changedCaptures > 2) throw new Error('worker failure');
    return png(changedCaptures === 1 ? RED : BLUE);
  };
  const selectors = ['.clean', '.changed'];
  await expect(run(deps, makeConfig(), selectors)).rejects.toThrow('worker failure');
  deps.captureScreenshot = async (_page, selector) => {
    expect(selector).toBe('.changed');
    return png(GREEN);
  };
  const resumed = await run(deps, makeConfig(), selectors);
  expect(resumed.map(row => row.result.pass)).toEqual([true, true]);
  expect(deps.incrementVisualRoundCounts).toHaveBeenCalledTimes(3);
  expect(deps.incrementVisualRoundCounts).toHaveBeenLastCalledWith([resumed[1].testPair.test]);
});

it('stops at the local retry limit and reports the closest pair when only one pool grows', async () => {
  const { deps, sleeps, counts } = makeDeps((attempt, side) =>
    side === 'ref' ? png(RED) : png(RED, 3 - attempt));
  const outcomes = await run(deps, makeConfig({ compareRetries: 2 }));

  expect(outcomes[0].result.pass).toBe(false);
  expect(outcomes[0].result.leastDiffPixels).toBe(1);
  expect(outcomes[0].result.diffBuffer).not.toBeNull();
  expect(outcomes[0].refFrame).not.toBeNull();
  // 3 attempts (0 + 2 retries): fresh sides each, all disposed. Backoff 10, 20.
  expect(counts()).toMatchObject({ created: 6, disposed: 6 });
  expect(sleeps).toEqual([10, 20]);
});

it('stops early once no new frames are captured (pixel-stable mismatch)', async () => {
  // Same mismatching pair every attempt → content-addressed pool never grows
  // past the first, so retrying can't help; bail after the first retry.
  const { deps, counts } = makeDeps((_attempt, side) => png(side === 'ref' ? RED : BLUE));
  const outcomes = await run(deps, makeConfig({ compareRetries: 5 }));

  expect(outcomes[0].result.pass).toBe(false);
  // attempt 0 + one retry that added nothing new, then stop — not all 5 retries.
  expect(counts().created).toBe(4);
});

// Crash-resume: the loop derives its pool from the config's screenshot dirs and
// the engine's fixed filename scheme (scenario 'S', selector 'document',
// viewport 'desktop' → key 'S_0_document_0_desktop'), so seeding that pool is
// exactly what an earlier crashed attempt leaves behind.
function seedPoolFrame(side: 'control' | 'experiment', buffer: Buffer): void {
  new ScreenshotPool(
    path.join(root, 'control_screenshots'),
    path.join(root, 'experiment_screenshots'),
    'S_0_document_0_desktop',
  ).add(side, buffer);
}

it('starts no rounds when saved screenshots already match', async () => {
  seedPoolFrame('control', png(GREEN));
  seedPoolFrame('experiment', png(GREEN));
  const { deps, counts } = makeDeps(() => png(BLUE));

  const [outcome] = await run(deps, makeConfig());

  expect(outcome.result.pass).toBe(true);
  expect(deps.incrementVisualRoundCounts).not.toHaveBeenCalled();
  expect(counts().captureCalls).toBe(0);
});

it('resumes from a frame persisted by an earlier (crashed) attempt', async () => {
  // The crashed attempt captured GREEN on the experiment side. This run's
  // fresh pair mismatches (ref GREEN vs test BLUE), but the fresh ref matches
  // the resumed experiment frame — a pass with no retries spent.
  seedPoolFrame('experiment', png(GREEN));
  const { deps, sleeps, counts } = makeDeps((_attempt, side) => png(side === 'ref' ? GREEN : BLUE));
  const outcomes = await run(deps, makeConfig());

  expect(outcomes[0].result.pass).toBe(true);
  // Matched via an accumulated frame, not a clean first capture.
  expect(outcomes[0].savedByRetries).toBe(true);
  expect(counts()).toEqual({ created: 2, disposed: 2, captureCalls: 2 });
  expect(sleeps).toEqual([]);
});

it('missing selector throws, with the attempt sides still disposed', async () => {
  const { deps, counts } = makeDeps((_attempt, side) => (side === 'ref' ? null : png(BLUE)));

  await expect(run(deps, makeConfig())).rejects.toThrow('Selector "document" not found on reference page');
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(counts()).toMatchObject({ created: 2, disposed: 2 });
});

it('skipMissingSelectors leaves the missing selector out and still inspects both pages', async () => {
  const { deps, counts } = makeDeps((_attempt, side) => (side === 'ref' ? png(BLUE) : null));
  const inspectPage = jest.fn(async () => {});

  await expect(run({ ...deps, inspectPage, skipMissingSelectors: true }, makeConfig())).resolves.toEqual([]);
  expect(inspectPage).toHaveBeenCalledTimes(2);
  expect(counts()).toMatchObject({ created: 2, disposed: 2, captureCalls: 2 });
});

describe('browser console verdict', () => {
  beforeEach(() => {
    mockEffectiveConfig.shared.browserConsole = { failOn: ['error', 'warn'], allowList: [] };
  });

  it('fails the unit, naming the side, and does not spend the retry budget', async () => {
    const { deps, sleeps, counts } = makeDeps(() => png(BLUE), { experiment: 'boom' });

    await expect(run(deps, makeConfig({ compareRetries: 2 })))
      .rejects.toThrow('console.error on side: boom');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sleeps).toEqual([]);
    expect(counts()).toMatchObject({ created: 2, disposed: 2 });
  });

  it('passes when the message is allowlisted', async () => {
    mockEffectiveConfig.shared.browserConsole = { failOn: ['error', 'warn'], allowList: ['boo'] };
    const { deps } = makeDeps(() => png(BLUE), { experiment: 'boom' });

    await expect(run(deps, makeConfig())).resolves.toHaveLength(1);
  });

  it('passes when failOn is empty (the off switch)', async () => {
    mockEffectiveConfig.shared.browserConsole = { failOn: [], allowList: [] };
    const { deps } = makeDeps(() => png(BLUE), { experiment: 'boom' });

    await expect(run(deps, makeConfig())).resolves.toHaveLength(1);
  });
});
