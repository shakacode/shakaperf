/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

const mockAxeAnalyze = jest.fn();

jest.mock('@axe-core/playwright', () => jest.fn().mockImplementation(() => {
  const builder: {
    withRules: jest.Mock;
    withTags: jest.Mock;
    disableRules: jest.Mock;
    analyze: jest.Mock;
  } = {
    withRules: jest.fn(() => builder),
    withTags: jest.fn(() => builder),
    disableRules: jest.fn(() => builder),
    analyze: mockAxeAnalyze,
  };
  return builder;
}));

jest.mock('sharp', () => jest.fn(() => ({
  metadata: jest.fn(async () => ({ width: 100, height: 80 })),
})));

import type { Page } from 'playwright-core';
import {
  compareScans,
  projectCompareResultForReport,
  summarizeFindings,
} from '../engine';
import { collectFilterOptions, isFindingVisible, primaryCompareTags } from '../report';
import { createVisregPageScanner } from '../shared-page';
import type { AccessibilityCompareFinding, AccessibilitySideScan } from '../types';
import type { AccessibilityViolation } from '../../../../audit/stages/accessibility/types';
import { DESKTOP_VIEWPORT } from 'shaka-shared';
import type { TestContext } from '../../../../stage/stage';
import { buildAbTestsConfig } from '../../../../config';

describe('accessibility compare classification', () => {
  it('matches a violation across sides when only generated class names differ', () => {
    // Real popmenu case: the same MUI box is `.jss162` on control and
    // `.jss192` on experiment because JSS numbers classes in mount order.
    const findings = compareScans(
      scan('control', [violation(
        'region',
        ['.jss192'],
        'moderate',
        '<div class="MuiBox-root jss192 jss188">',
      )]),
      scan('experiment', [violation(
        'region',
        ['.jss162'],
        'moderate',
        '<div class="MuiBox-root jss162 jss158">',
      )]),
    );

    expect(findings.map((finding) => finding.status)).toEqual(['unchanged']);
  });

  it('matches a violation whose compound selector lists its classes in either order', () => {
    const findings = compareScans(
      scan('control', [violation(
        'landmark-unique',
        ['.MuiCollapse-root.MuiCollapse-entered > div[role="region"]'],
        'moderate',
      )]),
      scan('experiment', [violation(
        'landmark-unique',
        ['.MuiCollapse-entered.MuiCollapse-root > div[role="region"]'],
        'moderate',
      )]),
    );

    expect(findings.map((finding) => finding.status)).toEqual(['unchanged']);
  });

  it('keeps distinct elements apart when only their generated names told them apart', () => {
    // Three separate regions, each identified solely by its JSS class. They
    // must stay three findings, not collapse into one because the stable key
    // cannot tell them apart.
    const sides = (offset: number) => [
      violation('region', [`.jss${offset + 1}`], 'moderate', `<div class="jss${offset + 1}">`),
      violation('region', [`.jss${offset + 2}`], 'moderate', `<div class="jss${offset + 2}">`),
      violation('region', [`.jss${offset + 3}`], 'moderate', `<div class="jss${offset + 3}">`),
    ];
    const findings = compareScans(scan('control', sides(190)), scan('experiment', sides(160)));

    expect(findings).toHaveLength(3);
    expect(findings.map((finding) => finding.status)).toEqual(
      ['unchanged', 'unchanged', 'unchanged'],
    );
  });

  it('collapses emotion and styled-components hashes too', () => {
    const findings = compareScans(
      scan('control', [
        violation('region', ['.css-1q2w3e'], 'moderate', '<div class="css-1q2w3e">'),
        violation('region', ['.sc-bdVaJa'], 'moderate', '<div class="sc-bdVaJa">'),
      ]),
      scan('experiment', [
        violation('region', ['.css-9z8y7x'], 'moderate', '<div class="css-9z8y7x">'),
        violation('region', ['.sc-gZMcBi'], 'moderate', '<div class="sc-gZMcBi">'),
      ]),
    );

    expect(findings.map((finding) => finding.status)).toEqual(['unchanged', 'unchanged']);
  });

  it('leaves hand-written css-/sc- class names alone, so a moved violation stays a regression', () => {
    // A contrast failure fixed in the header but introduced in the footer is
    // two findings, not one unchanged element with a renamed class.
    const findings = compareScans(
      scan('control', [violation('color-contrast', ['.sc-header a'], 'serious')]),
      scan('experiment', [violation('color-contrast', ['.css-footer a'], 'serious')]),
    );

    expect(findings.map((finding) => finding.status).sort()).toEqual(['fixed', 'new']);
  });

  it('still reports a genuinely new violation on a stable selector', () => {
    const findings = compareScans(
      scan('control', []),
      scan('experiment', [violation('button-name', ['.checkout-submit'], 'serious')]),
    );

    expect(findings.map((finding) => finding.status)).toEqual(['new']);
  });

  it('classifies new, fixed, unchanged, and changed findings by rule and target', () => {
    const unchanged = violation('html-has-lang', ['html'], 'serious');
    const changedControl = violation('color-contrast', ['.price'], 'moderate', 'old text');
    const changedExperiment = violation('color-contrast', ['.price'], 'serious', 'new text');
    const fixed = violation('button-name', ['button.old'], 'critical');
    const added = violation('aria-label', ['button.new'], 'serious');

    const findings = compareScans(
      scan('control', [unchanged, changedControl, fixed]),
      scan('experiment', [unchanged, changedExperiment, added]),
    );

    expect(findings.map((finding) => [finding.ruleId, finding.status])).toEqual([
      ['aria-label', 'new'],
      ['button-name', 'fixed'],
      ['color-contrast', 'changed'],
      ['html-has-lang', 'unchanged'],
    ]);
    expect(summarizeFindings(findings, scan('control', []), scan('experiment', [])))
      .toMatchObject({
        new: 1,
        fixed: 1,
        changed: 1,
        unchanged: 1,
        newByImpact: { serious: 1 },
        fixedByImpact: { critical: 1 },
        changedByImpact: { serious: 1 },
      });
  });

  it('summarizes bot-blocked side scans without implying accessibility deltas', () => {
    const summary = summarizeFindings([], {
      ...scan('control', []),
      blocked: true,
    }, scan('experiment', [violation('color-contrast', ['.price'], 'serious')]));

    expect(summary).toMatchObject({
      new: 0,
      fixed: 0,
      changed: 0,
      unchanged: 0,
      blocked: 1,
    });
  });

  it('does not collapse ordered shadow DOM target paths into one finding', () => {
    const control = shadowViolation('label', ['shop-card', 'button']);
    const experiment = shadowViolation('label', ['button', 'shop-card']);

    const findings = compareScans(
      scan('control', [control]),
      scan('experiment', [experiment]),
    );

    expect(findings.map((finding) => finding.status).sort()).toEqual(['fixed', 'new']);
  });

  it('truncates verbose node fields in report-safe comparison output', () => {
    const control = scan('control', [
      violation('color-contrast', ['.price'], 'serious', 'x'.repeat(800), 'y'.repeat(2500)),
    ]);
    const experiment = scan('experiment', [
      violation('color-contrast', ['.price'], 'serious', 'x'.repeat(800), 'y'.repeat(2500)),
    ]);
    const projected = projectCompareResultForReport({
      control,
      experiment,
      effectiveConfig: {
        tags: ['wcag2aa'],
        disableRules: [],
        includeRules: null,
      },
      findings: compareScans(control, experiment),
      summary: summarizeFindings([], control, experiment),
    });

    const sideNode = projected.control.violations[0].nodes[0];
    const findingNode = projected.findings[0].control!.nodes[0];
    expect(sideNode.html).toContain('[truncated from 800 chars]');
    expect(sideNode.failureSummary).toContain('[truncated from 2500 chars]');
    expect(findingNode.html).toContain('[truncated from 800 chars]');
    expect(findingNode.failureSummary).toContain('[truncated from 2500 chars]');
  });

  it('uses WCAG-focused tags for compare report filters and chips', () => {
    const finding = compareFinding({
      ruleId: 'color-contrast',
      tags: ['cat.color', 'wcag21aa', 'wcag2aa', 'wcag2aa'],
    });
    const options = collectFilterOptions([
      finding,
      compareFinding({
        ruleId: 'button-name',
        tags: ['best-practice', 'cat.name-role-value'],
      }),
    ]);

    expect([...options.tags]).toEqual(['wcag2aa', 'wcag21aa', 'best-practice']);
    expect(primaryCompareTags(finding.tags)).toEqual(['wcag2aa', 'wcag21aa']);
    expect(isFindingVisible(finding, {
      statuses: new Set(['new']),
      impacts: new Set(['serious']),
      rules: new Set(['color-contrast']),
      tags: new Set(['wcag2aa']),
    })).toBe(true);
    expect(isFindingVisible(finding, {
      statuses: new Set(['new']),
      impacts: new Set(['serious']),
      rules: new Set(['color-contrast']),
      tags: new Set(['best-practice']),
    })).toBe(false);
  });
});

describe('accessibility scan on the visreg page', () => {
  const ok = { url: 'http://localhost/scan', violations: [] };
  const missingLabel = {
    url: 'http://localhost/scan',
    violations: [{
      id: 'label', impact: 'critical', help: '', helpUrl: '', tags: [],
      nodes: [{ target: ['input'], html: '<input>', failureSummary: '' }],
    }],
  };

  beforeEach(() => mockAxeAnalyze.mockReset().mockResolvedValue(ok));

  it('compares the scans of both pages', async () => {
    mockAxeAnalyze.mockResolvedValueOnce(ok).mockResolvedValueOnce(missingLabel);
    const scanner = createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] });
    await scanner.inspectPage(fakePage(), true);
    await scanner.inspectPage(fakePage(), false);

    const result = await scanner.compare();

    expect(result.findings).toMatchObject([{ status: 'new', ruleId: 'label' }]);
    expect(result.control.screenshot?.imageHref).toBe('checkout-desktop/artifacts/control-accessibility-screenshot.png');
  });

  it('keeps the scans of the last visreg attempt', async () => {
    mockAxeAnalyze.mockResolvedValueOnce(ok).mockResolvedValueOnce(missingLabel);
    const scanner = createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await scanner.inspectPage(fakePage(), true);
      await scanner.inspectPage(fakePage(), false);
    }

    expect((await scanner.compare()).summary.new).toBe(0);
  });

  it('restarts a clock the test paused before axe runs', async () => {
    const page = fakePage();
    const resume = jest.spyOn(page.clock, 'resume');
    mockAxeAnalyze.mockImplementation(async () => {
      expect(resume).toHaveBeenCalledTimes(1);
      return ok;
    });

    await createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] }).inspectPage(page, true);

    expect(mockAxeAnalyze).toHaveBeenCalledTimes(1);
  });

  it('keeps what the test hovers hovered, although the page scrolls to its top', async () => {
    const send = jest.fn(async (command: string) => ({ root: { nodeId: 1 }, nodeIds: command === 'DOM.querySelectorAll' ? [7, 8] : [] }));
    const page = fakePage(undefined, 'chromium', send);
    const evaluate = jest.spyOn(page, 'evaluate');
    mockAxeAnalyze.mockResolvedValue(ok);

    await createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] }).inspectPage(page, true);

    const held = send.mock.calls.filter(([command]) => command === 'CSS.forcePseudoState');
    expect(held.map(([, options]: unknown[]) => options)).toEqual([7, 8].map((nodeId) => ({ nodeId, forcedPseudoClasses: ['hover'] })));
    expect(Math.max(...send.mock.invocationCallOrder)).toBeLessThan(evaluate.mock.invocationCallOrder[0]);
  });

  it('fails visreg when a page cannot be scanned', async () => {
    mockAxeAnalyze.mockRejectedValue(new Error('page closed'));
    const scanner = createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] });

    await expect(scanner.inspectPage(fakePage(), true)).rejects.toThrow('page closed');
    await expect(scanner.compare()).rejects.toThrow('without an accessibility scan');
  });

  it('marks bot-blocked sides and suppresses accessibility deltas', async () => {
    mockAxeAnalyze.mockResolvedValue(missingLabel);
    const scanner = createVisregPageScanner(fakeContext(), { tags: ['wcag2a'], disableRules: [] });
    await scanner.inspectPage(fakePage(), true);
    await scanner.inspectPage(fakePage({ title: 'Just a moment...', html: '<main>__cf_chl challenge-platform</main>' }), false);

    const result = await scanner.compare();

    expect(result.experiment.blocked).toBe(true);
    expect(result.summary.blocked).toBe(1);
    expect(result.findings).toEqual([]);
  });
});

function scan(
  side: AccessibilitySideScan['side'],
  violations: AccessibilityViolation[],
): AccessibilitySideScan {
  return {
    side,
    url: `http://localhost/${side}`,
    violations,
  };
}

function violation(
  ruleId: string,
  target: string[],
  impact: AccessibilityViolation['impact'],
  html = '<button>ok</button>',
  failureSummary = `${ruleId} failure`,
): AccessibilityViolation {
  return {
    ruleId,
    impact,
    help: `${ruleId} help`,
    helpUrl: `https://example.test/${ruleId}`,
    tags: ['wcag2aa'],
    nodes: [{
      target,
      html,
      failureSummary,
    }],
  };
}

function shadowViolation(ruleId: string, shadowPath: string[]): AccessibilityViolation {
  return {
    ruleId,
    impact: 'serious',
    help: `${ruleId} help`,
    helpUrl: `https://example.test/${ruleId}`,
    tags: ['wcag2aa'],
    nodes: [{
      target: [shadowPath],
      html: '<button>ok</button>',
      failureSummary: `${ruleId} failure`,
    }],
  };
}

function compareFinding({
  ruleId,
  tags,
}: {
  ruleId: string;
  tags: string[];
}): AccessibilityCompareFinding {
  return {
    status: 'new',
    signature: `${ruleId}|target`,
    ruleId,
    impact: 'serious',
    tags,
    experiment: {
      impact: 'serious',
      help: `${ruleId} help`,
      helpUrl: `https://example.test/${ruleId}`,
      tags,
      nodes: [{
        target: ['target'],
        html: '<button>ok</button>',
        failureSummary: `${ruleId} failure`,
      }],
    },
  };
}

function fakePage(probe = { title: 'Real page', html: '<main>ok</main>' }, browserName = 'firefox', send = jest.fn()): Page {
  return {
    clock: { resume: async () => {} },
    context: () => ({
      browser: () => ({ browserType: () => ({ name: () => browserName }) }),
      newCDPSession: async () => ({ send }),
    }),
    evaluate: async (_fn: unknown, arg?: unknown) => (
      Array.isArray(arg) ? arg.map(() => ({ x: 1, y: 2, width: 3, height: 4 })) : probe
    ),
    screenshot: async () => Buffer.from('png'),
  } as unknown as Page;
}

function fakeContext(): TestContext {
  return {
    test: { name: 'Checkout' },
    viewport: DESKTOP_VIEWPORT,
    controlURL: 'http://localhost:3030/control',
    experimentURL: 'http://localhost:3031/experiment',
    artifacts: {
      writeJson: async (name: string) => `checkout-desktop/artifacts/${name}`,
      writeFile: async (name: string) => `checkout-desktop/artifacts/${name}`,
    },
    config: buildAbTestsConfig({ shared: { controlURL: 'http://localhost:3030', experimentURL: 'http://localhost:3031', parallelism: 1, playwrightOptions: { browser: 'chromium', waitTimeout: 60_000 }, browserConsole: { failOn: ['error', 'warn'], allowList: [] } } }),
  } as unknown as TestContext;
}
