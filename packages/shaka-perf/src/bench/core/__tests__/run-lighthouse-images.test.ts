/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunnerResult } from 'lighthouse';
import { runLighthouse } from '../run-lighthouse';
import { generateHtmlDiffs } from '../html-diff';
import { runPatchedLighthouse } from '../patched-lighthouse';

jest.mock('../patched-lighthouse', () => ({ runPatchedLighthouse: jest.fn() }));
jest.mock('../extract-markers', () => ({
  extractLcpRawTraceTimestamp: () => null,
  extractTestAnnotationMarks: () => [],
}));
jest.mock('../network-activity', () => ({
  saveNetworkActivity: () => 2048,
  analyzeNetworkResources: () => [],
}));
jest.mock('../main-thread-tasks', () => ({ countMainThreadTasks: () => 3 }));
jest.mock('../summarize-performance-profile', () => ({ summarizePerformanceProfile() {} }));

const runnerResult = {
  artifacts: { Trace: { traceEvents: [] }, DevtoolsLog: [
    { method: 'Network.requestWillBeSent', params: { requestId: '1', request: { url: 'https://example.test/photo.png' } } },
    { method: 'Network.responseReceived', params: { requestId: '1', response: { mimeType: 'image/png', status: 200, headers: {} } } },
    { method: 'Network.dataReceived', params: { requestId: '1', dataLength: 42317 } },
    { method: 'Network.loadingFinished', params: { requestId: '1', encodedDataLength: 42615 } },
  ] },
  report: '',
  lhr: {
    categories: { performance: { score: 0.9 } },
    audits: Object.fromEntries([
      'first-contentful-paint', 'speed-index', 'largest-contentful-paint',
      'total-blocking-time', 'cumulative-layout-shift', 'server-response-time',
    ].map((id) => [id, { numericValue: 100 }])),
  },
} as unknown as RunnerResult;
const undersized = {
  url: 'https://example.test/photo.png',
  sourceWidth: 400, sourceHeight: 400, paintedWidth: 300, paintedHeight: 300, devicePixelRatio: 2,
  box: [0.1, 0.2, 0.3, 0.4],
};

describe('runLighthouse image resolution', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-lighthouse-images-'));
    jest.mocked(runPatchedLighthouse).mockResolvedValue(runnerResult);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it.each(['control', 'experiment'] as const)('saves the image bytes in the %s text and visual artifacts', async (group) => {
    const { phases } = await runLighthouse(group, 'https://example.test', {}, dir, true, Promise.resolve(), {
      minRatio: 0.9, maxRatio: 2, sizes: Promise.resolve([undersized]),
    });
    expect(phases).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'LCP', duration: 100_000 }),
      { phase: 'undersized-images', duration: 1, start: 0, sign: 1, unit: '' },
      { phase: 'oversized-images', duration: 0, start: 0, sign: 1, unit: '' },
      { phase: 'scaled-small-images', duration: 0, start: 0, sign: 1, unit: '' },
    ]));
    expect(fs.readFileSync(path.join(dir, `${group}_image_resolution.txt`), 'utf8'))
      .toBe('undersized   400x400 file, 600x600 needed, 42317 B  /photo.png\n');
    expect(fs.readFileSync(path.join(dir, `${group}_image_resolution.html`), 'utf8')).toContain('42317 B  /photo.png</li>');
  });

  it('includes both byte counts in the comparison dialog when only the file size changes', async () => {
    const sizes = Promise.resolve([{ ...undersized, sourceWidth: 600, sourceHeight: 600 }]);
    const options = { minRatio: 0.9, maxRatio: 2, sizes };
    await runLighthouse('control', 'https://example.test', {}, dir, true, Promise.resolve(), options);
    const experiment = structuredClone(runnerResult);
    for (const event of experiment.artifacts.DevtoolsLog) {
      if (event.method === 'Network.dataReceived') event.params.dataLength = 21437;
    }
    jest.mocked(runPatchedLighthouse).mockResolvedValue(experiment);
    await runLighthouse('experiment', 'https://example.test', {}, dir, true, Promise.resolve(), options);
    generateHtmlDiffs({ testResultsFolder: dir });
    const diff = fs.readFileSync(path.join(dir, 'image_resolution.diff.html'), 'utf8');
    expect(diff).toContain('-ok           600x600 file, 600x600 needed, 42317 B');
    expect(diff).toContain('+ok           600x600 file, 600x600 needed, 21437 B');
  });

  it('adds nothing when no image sizes were collected', async () => {
    const { phases } = await runLighthouse('experiment', 'https://example.test', {}, dir, true);
    expect(phases.filter(({ phase }) => phase.endsWith('-images'))).toEqual([]);
    expect(fs.existsSync(path.join(dir, 'experiment_image_resolution.txt'))).toBe(false);
  });
});
