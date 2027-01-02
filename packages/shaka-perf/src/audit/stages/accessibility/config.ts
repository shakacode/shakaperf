/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { AccessibilityConfig, AccessibilitySettings, PlaywrightOptions } from '../../../config';

export interface AccessibilityStageConfig {
  /** The file's `audit.accessibility`; a test's own wins. */
  accessibility: AccessibilityConfig;
  /**
   * File-level LAUNCH options for this stage — `resolvePlaywrightOptions(config,
   * 'accessibility')` (i.e. `shared.playwrightOptions` with
   * `visreg.playwrightOptions` over it), handed in by the pipeline builder. Launch-only: the
   * browser is launched once per worker slot and reused, so `browser`/`args`/
   * `browser`/`args` can't vary per-test. The per-scan context/navigation/timeout
   * options (`ignoreHTTPSErrors`, `waitTimeout`, `gotoParameters`) are re-resolved
   * from the PER-TEST effective config in `scanAccessibilityPage`, consistent
   * with `beforeNavigate`.
   */
  playwrightOptions: PlaywrightOptions;
}

export interface AccessibilityEffectiveConfig {
  tags: string[];
  disableRules: string[];
  includeRules: string[] | null;
  reportIncomplete: boolean;
}

export function effectiveAccessibilityConfig(settings: AccessibilitySettings): AccessibilityEffectiveConfig {
  const { tags, disableRules, includeRules, reportIncomplete } = settings;
  return { tags, disableRules, includeRules: includeRules ?? null, reportIncomplete: reportIncomplete ?? false };
}
