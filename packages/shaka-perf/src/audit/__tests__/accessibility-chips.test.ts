/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { stageIds } from '../../stage/stage-ids';
import { executionFixture } from '../../pipeline/__tests__/fixtures/execution';
import { DESKTOP_VIEWPORT, type AbTestDefinition } from 'shaka-shared';
import { createAuditPipeline } from '../pipeline';
import type { AccessibilityResult } from '../stages/accessibility';

function testDef(name: string): AbTestDefinition {
  return {
    name,
    startingPath: '/',
    file: null,
    line: null,
    testTypes: null,
    testFn: async () => {},
  };
}

function accessibilityResult(totalViolations: number): AccessibilityResult {
  return {
    totalViolations,
    effectiveConfig: {
      tags: ['wcag2aa'],
      disableRules: [],
      includeRules: null,
    },
    scans: [{
      viewportLabel: 'desktop',
      viewport: DESKTOP_VIEWPORT,
      url: 'http://localhost:3030/',
      violations: Array.from({ length: totalViolations }, (_, index) => ({
        ruleId: `rule-${index}`,
        impact: 'serious',
        help: 'Fix it',
        helpUrl: 'https://example.test/rule',
        tags: ['wcag2aa'],
        nodes: [],
      })),
    }],
  };
}

function chipsFor(result: AccessibilityResult) {
  const test = testDef('Checkout');
  const pipeline = createAuditPipeline({
    parallelism: 1,
    accessibility: {
      accessibility: { tags: ['wcag2aa'], disableRules: [] },
      playwrightOptions: { browser: 'chromium', waitTimeout: 60_000 },
    },
    agentReadiness: {
      enabled: false,
      playwrightOptions: { browser: 'chromium', waitTimeout: 60_000 },
    },
  });
  const chips = pipeline.chipsForAllTests([{
    test,
    results: {
      [stageIds.audit]: [],
      [stageIds.accessibility]: [{
        stage: stageIds.accessibility,
        measurement: result,
        outcome: {
          ...executionFixture(),
          kind: 'ok',
          stage: stageIds.accessibility,
          measurement: result,
        },
      }],
    },
  }]);
  return chips.get(test) ?? [];
}

describe('audit accessibility chips', () => {
  it('emits no accessibility chip for clean scans', () => {
    expect(chipsFor(accessibilityResult(0)).map((chip) => chip.tag))
      .not.toContain('accessibility violation');
  });

  it('emits a failing accessibility violation chip', () => {
    const chip = chipsFor(accessibilityResult(2))
      .find((candidate) => candidate.tag === 'accessibility violation');

    expect(chip).toMatchObject({
      text: 'accessibility: 2 violations',
      color: 'red',
    });
  });
});
