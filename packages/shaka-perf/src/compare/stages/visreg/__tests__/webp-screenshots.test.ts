/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import type { VisregArtifact } from '../../visreg';
import { replacePngsWithWebp } from '../webp-screenshots';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shaka-webp-screenshots-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

it('replaces every PNG with a WebP and points the results at it', async () => {
  const images = [
    'control_screenshots/hero__1.png',
    'control_screenshots/hero__unused-retry.png',
    'experiment_screenshots/hero__2.png',
    'experiment_screenshots/hero__2_pixelmatch_diff.png',
  ];
  for (const image of images) {
    fs.mkdirSync(path.dirname(path.join(dir, image)), { recursive: true });
    await sharp({ create: { width: 1280, height: 40, channels: 3, background: 'red' } })
      .png()
      .toFile(path.join(dir, image));
  }
  const [reference, , test, pixelmatchDiffImage] = images;
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({
    tests: [{ status: 'fail', pair: { selector: '#hero', reference, test, pixelmatchDiffImage } }],
  }));
  const artifact = {
    selector: '#hero',
    controlImage: `unit/${reference}`,
    experimentImage: `unit/${test}`,
    diffImage: `unit/${pixelmatchDiffImage}`,
  } as VisregArtifact;

  const result = await replacePngsWithWebp(dir, [artifact, { ...artifact, diffImage: null }], {
    screenshotQuality: 80,
    screenshotDownScale: 2,
  });

  const saved = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => path.extname(file) && file !== 'report.json')
    .sort();
  expect(saved).toEqual(images.map((image) => image.replace('.png', '.webp')).sort());
  expect(await sharp(path.join(dir, saved[0]!)).metadata()).toMatchObject({ format: 'webp', width: 640, height: 20 });
  expect(result).toEqual([
    {
      selector: '#hero',
      controlImage: 'unit/control_screenshots/hero__1.webp',
      experimentImage: 'unit/experiment_screenshots/hero__2.webp',
      diffImage: 'unit/experiment_screenshots/hero__2_pixelmatch_diff.webp',
    },
    expect.objectContaining({ diffImage: null }),
  ]);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8')).tests[0]).toEqual({
    status: 'fail',
    pair: {
      selector: '#hero',
      reference: 'control_screenshots/hero__1.webp',
      test: 'experiment_screenshots/hero__2.webp',
      pixelmatchDiffImage: 'experiment_screenshots/hero__2_pixelmatch_diff.webp',
    },
  });
});

it('shrinks a screenshot too tall for WebP instead of failing', async () => {
  for (const side of ['control_screenshots', 'experiment_screenshots']) {
    fs.mkdirSync(path.join(dir, side));
  }
  await sharp({ create: { width: 100, height: 20_000, channels: 3, background: 'red' } })
    .png()
    .toFile(path.join(dir, 'control_screenshots/page.png'));
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify({ tests: [] }));

  await replacePngsWithWebp(dir, [], { screenshotQuality: 80, screenshotDownScale: 1 });

  expect(await sharp(path.join(dir, 'control_screenshots/page.webp')).metadata())
    .toMatchObject({ format: 'webp', width: 82, height: 16_383 });
});
