/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../src/stage/stage-ids';
import { createServer, type Server } from 'node:http';
import { chromium, type Browser } from 'playwright';
import { PHONE_VIEWPORT } from 'shaka-shared';
import { createAuditPipeline, type AuditPipelineConfig } from '../../src/audit/pipeline';
import { createComparePipeline, type ComparePipelineConfig } from '../../src/compare/compare-pipeline';
import { renderReportHtml, reportDataForMode, type ReportData, type ReportOutcome } from '../../src/pipeline/report';
import { runDetailsFixture } from '../../src/pipeline/__tests__/fixtures/run-details';
import { imageModalFixture, TALL_IMAGE } from './image-modal-fixture';

jest.setTimeout(60_000);

const artifactHtml = 'data:text/html,<p>Saved artifact</p>';
const cases = [
  { pipeline: 'compare', index: 2, opener: '.a11y-compare-card__inspect', title: 'desktop accessibility comparison' },
  { pipeline: 'audit', index: 2, opener: '.a11y-thumb-button', title: 'mobile-tall accessibility issues' },
  { pipeline: 'audit', index: 0, opener: '.coverage-preview__button', title: 'desktop code coverage screenshot' },
  { pipeline: 'audit', index: 0, stage: stageIds.audit, measurement: { lighthouseHref: artifactHtml }, opener: '[data-stage="audit"] button:has-text("Lighthouse report")', title: 'desktop Lighthouse report' },
  { pipeline: 'audit', index: 0, stage: stageIds.buildAnnotatedTimeline, missingMetadata: true, measurement: { frames: [{ timeMs: 0, imgW: 390, imgH: 4096, imageHref: TALL_IMAGE }] }, opener: '[data-stage="build_annotated_timeline"] button:has(img)', title: 'desktop annotated timeline' },
] as const;

function fixture(example: typeof cases[number]): ReportData {
  const data = imageModalFixture(example.pipeline);
  const test = data.tests[example.index]!;
  const outcome = test.outcomes[0]!;
  if ('stage' in example) {
    outcome.stage = example.stage;
    outcome.measurement = example.measurement;
  }
  const metadata = runDetailsFixture(example.pipeline).tests[0]!.outcomes[0]!.executionDetails.measurementMetadata!;
  function metadataFor(message: string) {
    return {
      ...metadata,
      targets: metadata.targets.map(target => ({ ...target, commit: { ...target.commit!, message } })),
    };
  }
  const sibling: ReportOutcome = {
    ...outcome, kind: 'error', stage: stageIds.accessibility, measurement: undefined,
    executionDetails: {
      ...outcome.executionDetails, runId: 'unrelated-run', command: 'shaka-perf unrelated-artifact',
      measurementMetadata: metadataFor('Unrelated artifact commit'),
    },
    error: { message: 'Unrelated saved result' },
  };
  outcome.executionDetails = {
    ...outcome.executionDetails,
    command: 'shaka-perf selected-artifact',
    stageMetadata: example.opener === '.a11y-thumb-button' ? { 'scanned URL': 'https://example.test' } : {},
    measurementMetadata: 'missingMetadata' in example
      ? undefined : metadataFor('Selected artifact commit'),
  };
  test.outcomes = [outcome, sibling];
  data.tests = [test];
  return data;
}

describe('artifact modal measurement context', () => {
  let browser: Browser;
  let server: Server;
  let url: string;
  let data: ReportData;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html');
      response.end(renderReportHtml(data));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it.each([1440, 1050, 390])('packs accessibility counts and puts saved viewport dimensions last at %i px', async (width) => {
    data = fixture(cases[0]);
    const selected = data.tests[0]!.outcomes[0]!;
    selected.executionDetails = { ...selected.executionDetails, viewport: PHONE_VIEWPORT,
      stageMetadata: { viewport: `phone ${PHONE_VIEWPORT.width} × ${PHONE_VIEWPORT.height}` },
    };
    const page = await browser.newPage({ viewport: { width, height: 1100 } });
    try {
      await page.goto(url);
      await page.locator('.a11y-compare-card__inspect').click();
      const metadata = page.getByRole('dialog').locator('.card__metadata');
      const summary = metadata.locator('.ui-dialog__meta').last();
      expect(await summary.locator('dt').allTextContents()).toEqual(['new', 'fixed', 'changed', 'unchanged', 'viewport']);
      expect((await summary.locator('dd').allTextContents()).slice(0, 4)).toEqual(['1', '0', '0', '0']);
      expect(await summary.locator('dd').last().innerText()).toBe(`phone ${PHONE_VIEWPORT.width} × ${PHONE_VIEWPORT.height}`);
      const fields = summary.locator(':scope > div');
      const first = (await fields.nth(0).boundingBox())!;
      const second = (await fields.nth(1).boundingBox())!;
      expect(Math.abs(first.y - second.y)).toBeLessThan(1);
      expect(second.x).toBeGreaterThan(first.x);
      expect(await metadata.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      const wide = await metadata.evaluate(el => el.clientWidth >= 900);
      expect(await metadata.locator('.card__metadata-separator').isVisible()).toBe(wide);
    } finally { await page.close(); }
  });

  it.each(cases)('shows selected $pipeline $title context', async example => {
    data = fixture(example);
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    try {
      await page.goto(url);
      await page.locator(example.opener).first().click();
      const dialog = page.getByRole('dialog');
      expect(await dialog.locator('.ui-dialog__title').textContent()).toBe(`${example.title} · ${data.tests[0]!.name}`);
      const metadata = dialog.locator('.card__metadata');
      expect(await metadata.getAttribute('open')).not.toBeNull();
      expect(await metadata.textContent()).not.toContain('Unrelated artifact commit');
      const command = metadata.getByRole('button', { name: 'command', exact: true });
      if ('missingMetadata' in example) {
        // Derived artifacts without a saved execution must not borrow a sibling's command.
        expect(await command.count()).toBe(0);
      } else {
        expect(await metadata.textContent()).toContain('Selected artifact commit');
        await command.click();
        expect(await metadata.getByLabel('Latest command').textContent()).toBe('shaka-perf selected-artifact');
      }
      if (example.opener === '.a11y-thumb-button') {
        // Preserve the measured URL independently of framework target URLs.
        expect(await metadata.locator('.ui-dialog__meta dt').allTextContents()).toContain('scanned URL');
      }
    } finally { await page.close(); }
  });

  it('omits stripped dialog-only artifacts (screencast and raw a11y JSON) in self-contained reports', async () => {
    const timelineBase = fixture({
      ...cases[4],
      measurement: {
        frames: [{ timeMs: 0, imgW: 390, imgH: 4096, imageHref: TALL_IMAGE }],
        screencastHref: 'unit/artifacts/screencast.mp4',
      },
    } as unknown as typeof cases[number]);
    const auditStages = createAuditPipeline(timelineBase.meta.pipelineConfig as AuditPipelineConfig).stages;
    const compareBase = fixture(cases[0]);
    const visregMeasurement = compareBase.tests[0]!.outcomes[0]!.measurement as {
      accessibility: {
        comparisonArtifactHref?: string;
        control: { rawArtifactHref?: string };
        experiment: { rawArtifactHref?: string };
      };
    };
    visregMeasurement.accessibility.comparisonArtifactHref = 'unit/artifacts/comparison.json';
    visregMeasurement.accessibility.control.rawArtifactHref = 'unit/artifacts/control-raw.json';
    visregMeasurement.accessibility.experiment.rawArtifactHref = 'unit/artifacts/experiment-raw.json';
    const compareStages = createComparePipeline(compareBase.meta.pipelineConfig as ComparePipelineConfig).stages;

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      for (const mode of ['full', 'self-contained'] as const) {
        data = reportDataForMode(timelineBase, mode, auditStages, '/unused');
        await page.goto(url);
        await page.locator('[data-stage="build_annotated_timeline"] button:has(img)').first().click();
        const timelineDialog = page.getByRole('dialog');
        expect(await timelineDialog.locator('video').count()).toBe(mode === 'full' ? 1 : 0);

        data = reportDataForMode(compareBase, mode, compareStages, '/unused');
        await page.goto(url);
        await page.locator('.a11y-compare-card__inspect').click();
        const compareDialog = page.getByRole('dialog');
        const linkTexts = await compareDialog.locator('a').allTextContents();
        if (mode === 'full') {
          expect(linkTexts).toEqual(expect.arrayContaining(['raw JSON', 'control raw', 'experiment raw', 'comparison JSON']));
        } else {
          expect(linkTexts).not.toContain('raw JSON');
          expect(linkTexts).not.toContain('control raw');
          expect(linkTexts).not.toContain('experiment raw');
          expect(linkTexts).not.toContain('comparison JSON');
        }
      }
    } finally { await page.close(); }
  });
});
