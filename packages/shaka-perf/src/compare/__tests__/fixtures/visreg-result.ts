/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { AccessibilityCompareResult } from '../../stages/accessibility';
import type { VisregArtifact, VisregResult } from '../../stages/visreg';

export function visregResult(
  screenshots: VisregArtifact[],
  accessibility: Partial<AccessibilityCompareResult> = {},
): VisregResult {
  return {
    screenshots,
    accessibility: {
      control: { side: 'control', url: 'http://control.test/', violations: [] },
      experiment: { side: 'experiment', url: 'http://experiment.test/', violations: [] },
      effectiveConfig: { tags: [], disableRules: [], includeRules: null },
      failOnViolation: true,
      findings: [],
      summary: { new: 0, fixed: 0, changed: 0, unchanged: 0, blocked: 0, newByImpact: {}, fixedByImpact: {}, changedByImpact: {} },
      ...accessibility,
    },
  };
}
