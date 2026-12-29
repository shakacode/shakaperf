/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { clearRegistry } from 'shaka-shared';
import { acquireMeasurementLock } from '../../pipeline/measurement-lock';
import { createListTestsCommand } from '../program';

jest.mock('../../pipeline/measurement-lock');

describe('list-tests', () => {
  const tmpDir = path.join(__dirname, 'tmp-list-tests');
  const configPath = path.join(tmpDir, 'abtests.config.js');
  const testFile = path.join(tmpDir, 'pages.abtest.js');
  let log: jest.SpyInstance;

  const list = (...args: string[]) => (
    createListTestsCommand().parseAsync(['-c', configPath, '--testPathPattern', 'tmp-list-tests', ...args], { from: 'user' })
  );
  const output = () => log.mock.calls.map(([line]) => line).join('\n');

  beforeAll(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(configPath, `module.exports = ${JSON.stringify({
      shared: {
        controlURL: 'http://localhost:3020',
        experimentURL: 'http://localhost:3030',
        parallelism: 2,
        playwrightOptions: { browser: 'chromium', args: ['--no-sandbox'], waitTimeout: 60_000 },
        browserConsole: { failOn: [], allowList: [] },
      },
    })};`);
    fs.writeFileSync(testFile, [
      `const { abTest } = require(${JSON.stringify(require.resolve('shaka-shared'))});`,
      "abTest('Home page', { startingPath: '/' }, async () => {});",
      "abTest('Cart page', { startingPath: '/cart' }, async () => {});",
    ].join('\n'));
  });

  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => log.mockRestore());

  afterAll(() => {
    clearRegistry();
    fs.rmSync(tmpDir, { recursive: true });
  });

  it('prints every test with its path and source, without taking the measurement lock', async () => {
    await list();

    const source = path.relative(process.cwd(), testFile);
    expect(output()).toContain([
      `Home page\n    /  (${source}:2)`,
      `Cart page\n    /cart  (${source}:3)`,
      '2 test(s)',
    ].join('\n'));
    expect(acquireMeasurementLock).not.toHaveBeenCalled();
  });

  it('applies --filter the way a run does', async () => {
    await list('--filter', '^Cart');
    expect(output()).toContain('1 test(s)');
    expect(output()).not.toContain('Home page');

    await expect(list('--filter', 'Checkout')).rejects.toThrow('No tests matched filter "Checkout".');
  });
});
