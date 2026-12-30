/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import sharp from 'sharp';
import type { VisregConfig } from '../../../config';
import type { VisregArtifact } from '../visreg';

const SCREENSHOT_DIRS = ['control_screenshots', 'experiment_screenshots'];
const WEBP_MAX_HEIGHT = 16_383;
const REPORT_IMAGE_FIELDS = ['reference', 'test', 'pixelmatchDiffImage', 'diffImage'] as const;

interface EngineReport {
  tests: Array<{ pair: Partial<Record<typeof REPORT_IMAGE_FIELDS[number], string | null>> }>;
}

/**
 * Lossy, so it must run after everything that needs exact pixels: the
 * comparison, its retries, and the diff scan in `readVisregArtifacts`.
 */
export async function replacePngsWithWebp(
  visregDir: string,
  artifacts: readonly VisregArtifact[],
  { screenshotQuality, screenshotDownScale }: Pick<VisregConfig, 'screenshotQuality' | 'screenshotDownScale'>,
): Promise<VisregArtifact[]> {
  // Neither directory exists when every selector was missing and skipped.
  const dirs = SCREENSHOT_DIRS.map((dir) => path.join(visregDir, dir)).filter((dir) => fs.existsSync(dir));
  const pngs = dirs.flatMap((dir) => fs.readdirSync(dir)
    .filter((name) => name.endsWith('.png'))
    .map((name) => path.join(dir, name)));
  await Promise.all(pngs.map(async (png) => {
    const image = sharp(png);
    const { width } = await image.metadata();
    await image
      .resize({
        width: Math.ceil(width / screenshotDownScale),
        height: WEBP_MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: screenshotQuality })
      .toFile(webpPath(png));
  }));

  const reportPath = path.join(visregDir, 'report.json');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as EngineReport;
  for (const { pair } of report.tests) {
    for (const field of REPORT_IMAGE_FIELDS) {
      const image = pair[field];
      if (image) pair[field] = webpPath(image);
    }
  }
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  for (const png of pngs) fs.rmSync(png);

  for (const { pair } of report.tests) {
    if (pair.diffImage) console.log('See:', path.join(visregDir, pair.diffImage));
  }

  return artifacts.map((artifact) => ({
    ...artifact,
    controlImage: webpPath(artifact.controlImage),
    experimentImage: webpPath(artifact.experimentImage),
    diffImage: artifact.diffImage && webpPath(artifact.diffImage),
  }));
}

function webpPath(pngPath: string): string {
  return pngPath.replace(/\.png$/, '.webp');
}
