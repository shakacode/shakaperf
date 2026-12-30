/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { AbTestDefinition } from 'shaka-shared';
import {
  applyOverridesToFileConfig,
  applyOverridesToTest,
  CONFIG_OVERRIDES_ENV,
  splitConfigOverrides,
} from '../config-overrides';

const cli = (...args: string[]) => ['node', 'cli.js', ...args];

function override(...args: string[]) {
  process.env[CONFIG_OVERRIDES_ENV] = JSON.stringify(splitConfigOverrides(cli('compare', '--', ...args)).overrides);
}

afterEach(() => { delete process.env[CONFIG_OVERRIDES_ENV]; });

describe('splitConfigOverrides', () => {
  it('takes what follows -- off the command and reads values as JSON, or else as text', () => {
    expect(splitConfigOverrides(cli(
      'bisect', 'main', '--categories', 'visreg', '--',
      'visreg.maxNumDiffPixels=0', 'visreg.viewports=["phone"]', 'shared.controlURL=http://a.test/?x=1',
    ))).toEqual({
      argv: cli('bisect', 'main', '--categories', 'visreg'),
      overrides: [
        { path: ['visreg', 'maxNumDiffPixels'], value: 0 },
        { path: ['visreg', 'viewports'], value: ['phone'] },
        { path: ['shared', 'controlURL'], value: 'http://a.test/?x=1' },
      ],
    });
  });

  it.each([
    [cli('servers', 'run-cmd', 'control', '--', 'env', 'A=1')],
    [cli('troubleshoot', 'eval', 'page', '--', '-1')],
  ])('leaves -- alone in commands that give it another meaning: %j', (argv) => {
    expect(splitConfigOverrides(argv)).toEqual({ argv, overrides: [] });
  });

  it.each(['visreg.maxNumDiffPixels', '=1', 'visreg..x=1'])('rejects %s', (text) => {
    expect(() => splitConfigOverrides(cli('compare', '--', text))).toThrow('Invalid config override');
  });
});

describe('applying overrides', () => {
  it('changes only the named option of the file config, and does not touch the original', () => {
    override('visreg.maxNumDiffPixels=0', 'perf.lighthouseConfig.maxWaitForLoad=9');
    const file = { visreg: { maxNumDiffPixels: 50, compareRetries: 1 } };
    expect(applyOverridesToFileConfig(file)).toEqual({
      visreg: { maxNumDiffPixels: 0, compareRetries: 1 },
      perf: { lighthouseConfig: { maxWaitForLoad: 9 } },
    });
    expect(file.visreg.maxNumDiffPixels).toBe(50);
  });

  it("wins over a test's own value and adds nothing the test did not set", () => {
    override('visreg.maxNumDiffPixels=0', 'visreg.compareRetries=5');
    const test = { name: 'Cart', config: { visreg: { maxNumDiffPixels: 900 } } } as AbTestDefinition;
    expect(applyOverridesToTest(test).config).toEqual({ visreg: { maxNumDiffPixels: 0 } });
  });

  it('refuses to reach inside a list', () => {
    override('visreg.viewports.0="phone"');
    expect(() => applyOverridesToFileConfig({ visreg: { viewports: ['desktop'] } })).toThrow('Set its whole value');
  });
});
