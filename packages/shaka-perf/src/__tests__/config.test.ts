/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import {
  DEFAULT_ACCESSIBILITY_TAGS,
  buildAbTestsConfig,
  resolvePlaywrightOptions,
  resolveViewports,
  viewportsByStageCategory,
  viewportsForCategory,
} from '../config';
import type { AbTestDefinition, AccessibilityConfigInput } from 'shaka-shared';
import { applyPerTestConfigOverrides } from '../effective-config';

function baseConfig(extra: Record<string, unknown> = {}) {
  const { shared, ...sections } = extra;
  return {
    shared: {
      controlURL: 'http://localhost:3020',
      experimentURL: 'http://localhost:3030',
      parallelism: 2,
      playwrightOptions: { browser: 'chromium', args: ['--no-sandbox'], waitTimeout: 60_000 },
      browserConsole: { failOn: ['error', 'warn'], allowList: [] },
      // Merged INTO the defaults so a caller can add one shared key without
      // restating the required ones.
      ...(shared as Record<string, unknown> | undefined),
    },
    ...sections,
  };
}

const withBrowserConsole = (browserConsole: unknown) =>
  baseConfig({ shared: { browserConsole } });

describe('accessibility config', () => {
  it('gives visreg and audit the same defaults', () => {
    const config = buildAbTestsConfig(baseConfig());

    for (const accessibility of [config.visreg.accessibility, config.audit.accessibility]) {
      expect(accessibility).toEqual({ tags: [...DEFAULT_ACCESSIBILITY_TAGS], disableRules: [] });
    }
    expect(resolvePlaywrightOptions(config, 'accessibility')).toMatchObject({
      browser: 'chromium',
      args: ['--no-sandbox'],
    });
  });

  it("accepts 'enabled', 'disabled' or settings, and names them on anything else", () => {
    const parse = (accessibility: unknown) => buildAbTestsConfig(baseConfig({ visreg: { accessibility } })).visreg.accessibility;

    expect(parse('enabled')).toEqual(parse(undefined));
    expect(parse('disabled')).toBe('disabled');
    expect(parse({ tags: ['wcag2a'] })).toEqual({ tags: ['wcag2a'], disableRules: [] });
    expect(() => parse('off')).toThrow("visreg.accessibility: expected 'enabled', 'disabled' or { tags, disableRules, includeRules }");
    expect(() => parse({ disableRule: [] })).toThrow("visreg.accessibility: Unrecognized key(s) in object: 'disableRule'");
  });

  it('lets a test replace the setting of the file', () => {
    const effective = (file: unknown, test: AccessibilityConfigInput) => applyPerTestConfigOverrides(
      buildAbTestsConfig(baseConfig({ visreg: { accessibility: file } })),
      { config: { visreg: { accessibility: test } } } as AbTestDefinition,
    ).visreg.accessibility;

    expect(effective('disabled', { disableRules: ['image-alt'] })).toMatchObject({ disableRules: ['image-alt'] });
    expect(effective({ disableRules: ['image-alt'] }, 'disabled')).toBe('disabled');
    expect(effective({ disableRules: ['image-alt'] }, 'enabled')).toMatchObject({ disableRules: [] });
  });

  it('keeps the options of the two commands apart', () => {
    const config = buildAbTestsConfig(baseConfig({
      visreg: { accessibility: 'disabled' },
      audit: { accessibility: { disableRules: ['color-contrast'] } },
    }));

    expect(config.visreg.accessibility).toBe('disabled');
    expect(config.audit.accessibility).toMatchObject({ disableRules: ['color-contrast'] });
  });

  it('scans accessibility at shared.viewports even when perf overrides viewports', () => {
    const config = buildAbTestsConfig(baseConfig({
      shared: { viewports: ['desktop'] },
      perf: { viewports: ['phone'] },
    }));

    expect(viewportsByStageCategory(config).accessibility.map((v) => v.label)).toEqual(['desktop']);
  });

  it('rejects the removed top-level section', () => {
    expect(() => buildAbTestsConfig(baseConfig({ accessibility: { disableRules: ['color-contrast'] } })))
      .toThrow("Unrecognized key(s) in object: 'accessibility'");
  });
});

describe('resolveViewports', () => {
  it('resolves labels to their shared.viewportDefinitions in list order', () => {
    const config = buildAbTestsConfig(baseConfig());

    const resolved = resolveViewports(['phone', 'desktop'], config.shared.viewportDefinitions);
    expect(resolved.map((v) => v.label)).toEqual(['phone', 'desktop']);
    expect(resolved[0].width).toBeGreaterThan(0);
  });

  it('throws on a label with no shared.viewportDefinitions entry (per-test typo)', () => {
    const config = buildAbTestsConfig(baseConfig());

    expect(() => resolveViewports(['phome'], config.shared.viewportDefinitions)).toThrow(
      "Unknown viewport label 'phome' — defined in shared.viewportDefinitions: 'desktop', 'tablet', 'phone'.",
    );
  });
});

describe('shared.viewports and perf.viewports', () => {
  it('defaults to desktop + phone for every category', () => {
    const byCategory = viewportsByStageCategory(buildAbTestsConfig(baseConfig()));

    for (const category of ['visreg', 'perf', 'audit', 'accessibility', 'code_coverage'] as const) {
      expect(byCategory[category].map((v) => v.label)).toEqual(['desktop', 'phone']);
    }
  });

  it('uses shared.viewports for every category except perf when perf.viewports is set', () => {
    const byCategory = viewportsByStageCategory(buildAbTestsConfig(baseConfig({
      shared: {
        ...baseConfig().shared,
        viewports: ['tablet'],
      },
      perf: { viewports: ['desktop'] },
    })));

    expect(byCategory.perf.map((v) => v.label)).toEqual(['desktop']);
    for (const category of ['visreg', 'audit', 'accessibility', 'code_coverage'] as const) {
      expect(byCategory[category].map((v) => v.label)).toEqual(['tablet']);
    }
  });

  // The registry stays wider than the run list on purpose: defining a viewport
  // must not run it, or `shared.viewports` would have nothing to narrow.
  it('does not run every defined viewport', () => {
    const config = buildAbTestsConfig(baseConfig());

    expect(config.shared.viewportDefinitions.map((v) => v.label))
      .toEqual(['desktop', 'tablet', 'phone']);
    expect(config.shared.viewports).toEqual(['desktop', 'phone']);
  });

  it('rejects a shared.viewports label that no definition covers', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      shared: { ...baseConfig().shared, viewports: ['watch'] },
    }))).toThrow('shared.viewports: unknown viewport label "watch"');
  });

  it('rejects a perf.viewports label that no definition covers', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      perf: { viewports: ['watch'] },
    }))).toThrow('perf.viewports: unknown viewport label "watch"');
  });

  const TABLET_ONLY = {
    label: 'tablet', width: 768, height: 1024,
    formFactor: 'mobile' as const, deviceScaleFactor: 2,
  };

  it('always validates shared.viewports even when perf.viewports is pinned', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      shared: { ...baseConfig().shared, viewportDefinitions: [TABLET_ONLY] },
      perf: { viewports: ['tablet'] },
    }))).toThrow('shared.viewports: unknown viewport label "desktop"');

    const config = buildAbTestsConfig(baseConfig({
      shared: { ...baseConfig().shared, viewportDefinitions: [TABLET_ONLY], viewports: ['tablet'] },
      perf: { viewports: ['tablet'] },
    }));
    for (const category of ['visreg', 'perf', 'audit', 'accessibility', 'code_coverage'] as const) {
      expect(viewportsForCategory(config, category).map((v) => v.label)).toEqual(['tablet']);
    }
  });

  it('rejects removed category viewports on visreg and audit', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      visreg: { viewports: ['desktop'] },
    }))).toThrow(/visreg: Unrecognized key.*viewports/);

    expect(() => buildAbTestsConfig(baseConfig({
      audit: { viewports: ['desktop'] },
    }))).toThrow(/audit: Unrecognized key.*viewports/);
  });
});

describe('perf config', () => {
  it('defaults to the documented practical timing regression threshold', () => {
    const config = buildAbTestsConfig(baseConfig());

    expect(config.perf.regressionThreshold).toBe(50);
  });
});

describe('visreg config', () => {
  it('parses mismatchThreshold with its 0.1 default', () => {
    expect(buildAbTestsConfig(baseConfig()).visreg.mismatchThreshold).toBe(0.1);
    expect(buildAbTestsConfig(baseConfig({
      visreg: { mismatchThreshold: 0.01 },
    })).visreg.mismatchThreshold).toBe(0.01);
  });

  // The schema is `.strict()`, so a renamed key is rejected by name instead of
  // being stripped into a silent fall back to the 0.1 default.
  it('rejects the renamed defaultMisMatchThreshold key loudly', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      visreg: { defaultMisMatchThreshold: 0.01 },
    }))).toThrow(/Unrecognized key.*defaultMisMatchThreshold/);
  });

  // Removed key: without strictness a user who relied on
  // `requireSameDimensions: false` would see previously-tolerated resizes fail
  // with an undiscoverable cause.
  it('fails loudly on the removed requireSameDimensions key', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      visreg: { requireSameDimensions: false },
    }))).toThrow(/Unrecognized key.*requireSameDimensions/);
  });
});

describe('bisect config', () => {
  it('defaults container rebuilding', () => {
    expect(buildAbTestsConfig(baseConfig()).bisect).toEqual({
      rebuildContainer: false,
      repairs: [],
    });
  });

  it('preserves explicit container rebuilding', () => {
    expect(buildAbTestsConfig(baseConfig({
      bisect: {
        rebuildContainer: true,
      },
    })).bisect).toEqual({
      rebuildContainer: true,
      repairs: [],
    });
  });

  it('parses ordered repair definitions and their defaults', () => {
    expect(buildAbTestsConfig(baseConfig({
      bisect: {
        repairs: [
          {
            id: 'backport-test',
            purpose: 'Restore a test on older commits',
            patch: './patches/backport-test.patch',
            appliesTo: { through: 'feature^' },
          },
          {
            id: 'seed-data',
            kind: 'data',
            purpose: 'Seed the legacy checkout',
            patch: './patches/seed-data.patch',
            appliesTo: { commits: ['abc123', 'def456'] },
            prepareCommands: [{ description: 'Seed', command: 'bin/seed' }],
            cleanupCommands: [{ description: 'Unseed', command: 'bin/unseed' }],
          },
          {
            id: 'universal-build-fix',
            kind: 'build',
            purpose: 'Keep every evaluated commit buildable',
            patch: './patches/universal-build-fix.patch',
            appliesTo: { all: true },
          },
        ],
      },
    })).bisect.repairs).toEqual([
      {
        id: 'backport-test',
        kind: 'other',
        purpose: 'Restore a test on older commits',
        patch: './patches/backport-test.patch',
        appliesTo: { through: 'feature^' },
        prepareCommands: [],
        cleanupCommands: [],
      },
      {
        id: 'seed-data',
        kind: 'data',
        purpose: 'Seed the legacy checkout',
        patch: './patches/seed-data.patch',
        appliesTo: { commits: ['abc123', 'def456'] },
        prepareCommands: [{ description: 'Seed', command: 'bin/seed' }],
        cleanupCommands: [{ description: 'Unseed', command: 'bin/unseed' }],
      },
      {
        id: 'universal-build-fix',
        kind: 'build',
        purpose: 'Keep every evaluated commit buildable',
        patch: './patches/universal-build-fix.patch',
        appliesTo: { all: true },
        prepareCommands: [],
        cleanupCommands: [],
      },
    ]);
  });

  it.each([
    {
      name: 'duplicate ids',
      repairs: [
        repair({ id: 'same' }),
        repair({ id: 'same', patch: './second.patch' }),
      ],
      error: /duplicate repair id/i,
    },
    {
      name: 'unsafe ids',
      repairs: [repair({ id: '../escape' })],
      error: /filesystem-safe identifier/i,
    },
    {
      name: 'empty paths',
      repairs: [repair({ patch: ' ' })],
      error: /patch is required/i,
    },
    {
      name: 'mixed selectors',
      repairs: [repair({ appliesTo: { commits: ['abc'], through: 'def' } })],
      error: /unrecognized key|invalid input/i,
    },
    {
      name: 'mixed all selector',
      repairs: [repair({ appliesTo: { all: true, commits: ['abc'] } })],
      error: /unrecognized key|invalid input/i,
    },
    {
      name: 'disabled all selector',
      repairs: [repair({ appliesTo: { all: false } })],
      error: /invalid input/i,
    },
    {
      name: 'unknown fields',
      repairs: [repair({ legacyRange: 'abc..def' })],
      error: /unrecognized key/i,
    },
  ])('rejects $name in repair configuration', ({ repairs, error }) => {
    expect(() => buildAbTestsConfig(baseConfig({ bisect: { repairs } }))).toThrow(error);
  });

});

describe('agentReadiness config', () => {
  it('defaults agent-readiness to disabled', () => {
    expect(buildAbTestsConfig(baseConfig()).agentReadiness).toEqual({ enabled: false });
  });

  it('preserves an explicit enable', () => {
    expect(buildAbTestsConfig(baseConfig({
      agentReadiness: { enabled: true },
    })).agentReadiness).toEqual({ enabled: true });
  });
});

describe('audit.screenshotCoveragePlugin', () => {
  const plugin = {
    name: 'stamped',
    locate: (element: Element) => element.getAttribute('data-source'),
    resolve: async () => [],
  };

  it('defaults to no plugin', () => {
    expect(buildAbTestsConfig(baseConfig()).audit.screenshotCoveragePlugin).toBeUndefined();
  });

  it('accepts the built-ins by name and a custom plugin by object', () => {
    expect(buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: 'react18' } }))
      .audit.screenshotCoveragePlugin).toBe('react18');
    expect(buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: 'react19' } }))
      .audit.screenshotCoveragePlugin).toBe('react19');
    expect(buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: plugin } }))
      .audit.screenshotCoveragePlugin).toBe(plugin);
  });

  it('rejects anything else, naming what it wanted', () => {
    expect(() => buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: 'react17' } })))
      .toThrow(/audit\.screenshotCoveragePlugin: expected 'react18', 'react19', or a plugin object/);
    expect(() => buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: { name: 'x' } } })))
      .toThrow(/audit\.screenshotCoveragePlugin/);
  });

  it('lets a per-test override replace the file plugin', () => {
    const effective = applyPerTestConfigOverrides(
      buildAbTestsConfig(baseConfig({ audit: { screenshotCoveragePlugin: 'react18' } })),
      {
        name: 'Legacy page',
        startingPath: '/legacy',
        file: null,
        line: null,
        testTypes: null,
        testFn: async () => {},
        config: { audit: { screenshotCoveragePlugin: plugin } },
      },
    );

    expect(effective.audit.screenshotCoveragePlugin).toEqual(plugin);
  });
});

describe('shared.browserConsole config', () => {
  it('requires the section and both of its fields', () => {
    const base = baseConfig();
    const { browserConsole: _dropped, ...sharedWithout } = base.shared;
    expect(() => buildAbTestsConfig({ ...base, shared: sharedWithout }))
      .toThrow(/shared\.browserConsole: Required/);
    expect(() => buildAbTestsConfig(withBrowserConsole({ allowList: [] })))
      .toThrow(/shared\.browserConsole\.failOn: Required/);
    expect(() => buildAbTestsConfig(withBrowserConsole({ failOn: [] })))
      .toThrow(/shared\.browserConsole\.allowList: Required/);
  });

  it('parses what the config states', () => {
    expect(buildAbTestsConfig(withBrowserConsole({ failOn: ['error'], allowList: ['noise'] }))
      .shared.browserConsole).toEqual({ failOn: ['error'], allowList: ['noise'] });
  });

  it('rejects a level that is not a console method, and an unknown key', () => {
    expect(() => buildAbTestsConfig(withBrowserConsole({ failOn: ['warning'], allowList: [] })))
      .toThrow(/shared\.browserConsole\.failOn/);
    expect(() => buildAbTestsConfig(withBrowserConsole({
      failOn: [], allowList: [], allowlist: ['typo'],
    }))).toThrow(/shared\.browserConsole: Unrecognized key.*allowlist/);
  });

  it('lets a per-test override REPLACE the file allowList, not extend it', () => {
    const effective = applyPerTestConfigOverrides(
      buildAbTestsConfig(withBrowserConsole({ failOn: ['error', 'warn'], allowList: ['file'] })),
      {
        name: 'Cart',
        startingPath: '/cart',
        file: null,
        line: null,
        testTypes: null,
        testFn: async () => {},
        config: { shared: { browserConsole: { allowList: ['test'] } } },
      },
    );

    expect(effective.shared.browserConsole).toEqual({ failOn: ['error', 'warn'], allowList: ['test'] });
  });
});

describe('playwrightOptions', () => {
  it('is required on shared — no hidden launch defaults', () => {
    expect(() => buildAbTestsConfig({
      shared: {
        controlURL: 'http://localhost:3020',
        experimentURL: 'http://localhost:3030',
        parallelism: 2,
      },
    })).toThrow(/shared\.playwrightOptions/);
  });

  it('requires an explicit browser', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      shared: {
        controlURL: 'http://localhost:3020',
        experimentURL: 'http://localhost:3030',
        parallelism: 2,
        playwrightOptions: { args: ['--no-sandbox'], waitTimeout: 60_000 },
      },
    }))).toThrow(/browser/);
  });

  it('defaults waitTimeout to 60s — the one wait cap every Playwright engine respects', () => {
    const config = buildAbTestsConfig(baseConfig({
      shared: {
        controlURL: 'http://localhost:3020',
        experimentURL: 'http://localhost:3030',
        parallelism: 2,
        playwrightOptions: { browser: 'chromium' },
      },
    }));
    expect(config.shared.playwrightOptions.waitTimeout).toBe(60_000);
  });

  it('resolves shared for every category exactly as written', () => {
    const config = buildAbTestsConfig(baseConfig());

    for (const category of ['visreg', 'perf', 'audit', 'accessibility'] as const) {
      expect(resolvePlaywrightOptions(config, category)).toEqual({
        browser: 'chromium',
        args: ['--no-sandbox'],
        waitTimeout: 60_000,
      });
    }
  });

  it('overrides per-key for visreg and perf, leaving the rest of shared intact', () => {
    const config = buildAbTestsConfig(baseConfig({
      shared: {
        controlURL: 'http://localhost:3020',
        experimentURL: 'http://localhost:3030',
        parallelism: 1,
        playwrightOptions: { browser: 'chromium', args: ['--no-sandbox'], waitTimeout: 60_000 },
      },
      visreg: { playwrightOptions: { ignoreHTTPSErrors: false } },
      perf: { playwrightOptions: { args: ['--disable-gpu'] } },
    }));

    expect(resolvePlaywrightOptions(config, 'visreg')).toEqual({
      browser: 'chromium',
      args: ['--no-sandbox'],
      ignoreHTTPSErrors: false,
      waitTimeout: 60_000,
    });
    expect(resolvePlaywrightOptions(config, 'perf')).toEqual({
      browser: 'chromium',
      args: ['--disable-gpu'],
      waitTimeout: 60_000,
    });
    // The audit's scan opens the page as visreg does; audit itself has no override.
    expect(resolvePlaywrightOptions(config, 'accessibility')).toEqual(resolvePlaywrightOptions(config, 'visreg'));
    expect(resolvePlaywrightOptions(config, 'audit')).toEqual({
      browser: 'chromium',
      args: ['--no-sandbox'],
      waitTimeout: 60_000,
    });
  });

  // Visibility is the framework's, from `--headed`. A committed config used to
  // be able to beat the command line; now it can't set it at all.
  it('rejects headless in any section, naming the section', () => {
    for (const section of ['shared', 'visreg', 'perf'] as const) {
      const base = baseConfig() as Record<string, unknown>;
      base[section] = {
        ...(base[section] as object | undefined),
        playwrightOptions: { browser: 'chromium', headless: false },
      };
      expect(() => buildAbTestsConfig(base)).toThrow(
        new RegExp(`${section}\\.playwrightOptions\\.headless is not settable`),
      );
    }
  });

  // Visibility never reaches the resolved options at all — every launcher takes
  // `headed` as its own argument.
  it('never puts headless on the resolved options', () => {
    const config = buildAbTestsConfig(baseConfig());

    expect(resolvePlaywrightOptions(config, 'visreg')).not.toHaveProperty('headless');
  });

  it('fails loudly on the legacy engineOptions key in any section', () => {
    for (const section of ['shared', 'visreg', 'perf', 'audit']) {
      const base = baseConfig() as Record<string, unknown>;
      // Merge into the section rather than replacing it, so `shared` keeps its
      // required fields and the stale key is the only thing wrong.
      expect(() => buildAbTestsConfig({
        ...base,
        [section]: { ...(base[section] as object), engineOptions: { browser: 'chromium' } },
      })).toThrow(new RegExp(`${section}: Unrecognized key.*engineOptions`));
    }
  });

  // Only visreg/perf have a category override; on audit the key
  // is the natural wrong guess after the engineOptions rename, and would
  // otherwise be stripped and silently ignored.
  it('fails loudly on playwrightOptions in audit, which has no category override', () => {
    expect(() => buildAbTestsConfig(baseConfig({
      audit: { playwrightOptions: { headless: false } },
    }))).toThrow(/audit: Unrecognized key.*playwrightOptions/);
  });
});
function repair(overrides: Record<string, unknown> = {}) {
  return {
    id: 'repair-one',
    purpose: 'Compatibility repair',
    patch: './repair.patch',
    appliesTo: { through: 'HEAD' },
    ...overrides,
  };
}
