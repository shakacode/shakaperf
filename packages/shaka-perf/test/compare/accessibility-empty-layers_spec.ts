/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import AxeBuilder from '@axe-core/playwright';
import { chromium, type Browser, type Page } from 'playwright';
import { hideEmptyLayers } from '../../src/compare/stages/accessibility/shared-page';

jest.setTimeout(60_000);

const LAYER = 'position:absolute;inset:0;pointer-events:none';
const button = (layer: string): string => `<main><button style="position:relative;color:#fff;background:#fff">Menu${layer}</button></main>`;

/** What axe couldn't decide about the button's color. */
async function undecided(page: Page): Promise<unknown[]> {
  const { incomplete } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  return incomplete.flatMap(({ nodes }) => nodes.map((node) => node.any[0]!.data.messageKey));
}

describe('hideEmptyLayers', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser.close(); });
  beforeEach(async () => { page = await (await browser.newContext()).newPage(); });

  it('lets axe read the text under a layer that draws nothing', async () => {
    await page.setContent(button(`<span style="${LAYER}"></span>`));
    expect(await undecided(page)).toEqual(['bgOverlap']);

    await page.evaluate(hideEmptyLayers);

    expect(await undecided(page)).toEqual(['equalRatio']);
  });

  it('hides a layer the page adds later', async () => {
    await page.setContent(button(''));
    await page.evaluate(hideEmptyLayers);

    await page.evaluate((style) => document.querySelector('button')!.insertAdjacentHTML('beforeend', `<span style="${style}"></span>`), LAYER);

    expect(await undecided(page)).toEqual(['equalRatio']);
  });

  it.each(['background:#000', 'background-image:linear-gradient(#000,#111)', 'border:1px solid #000', 'box-shadow:inset 0 0 9px #000', 'pointer-events:auto'])('keeps a layer with %s', async (style) => {
    await page.setContent(button(`<span style="${LAYER};${style}"></span>`));

    await page.evaluate(hideEmptyLayers);

    expect(await page.locator('button span').evaluate((layer) => getComputedStyle(layer).visibility)).toBe('visible');
  });
});
