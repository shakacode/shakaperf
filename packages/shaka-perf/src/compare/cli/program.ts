/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { Command } from 'commander';
import { withAbTestsConfigPath } from '../../effective-config';
import { findAbTestsConfig, loadAbTestsConfig } from '../../config-loader';
import { buildAbTestsConfig } from '../../config';
import { RESULTS_DIR_OPTION_DESCRIPTION, resultsRootFor, runPipeline } from '../../pipeline/runner';
import { RETRY_FAILED_OPTION_DESCRIPTION, resolveRunFilter } from '../../pipeline/retry-failed';
import { selectedViewportFilter, VIEWPORT_OPTION_DESCRIPTION } from '../../pipeline/viewport-selection';
import { BURN_OPTION_DESCRIPTION, parseBurnOption } from '../../pipeline/burn';
import {
  SETTLE_AFTER_TEST_OPTION_DESCRIPTION,
  parseSettleAfterTestOption,
  withSettleInTimeout,
} from '../../pipeline/settle-after-test';
import { printReportSummary, reportPipelineFailure } from '../../pipeline/report-summary';
import {
  comparePipelineConfigFromAbTests,
  createComparePipeline,
  comparePipelineMetadata,
} from '../compare-pipeline';
import {
  addCompareMeasurementOptions,
  type CompareMeasurementOptionDefaults,
} from './shared-options';

export function createCompareCommand(
  optionDefaults?: CompareMeasurementOptionDefaults,
): Command {
  const validCategories = comparePipelineMetadata.categories;
  const validStages = comparePipelineMetadata.stages;
  const compare = new Command('compare')
    .description(comparePipelineMetadata.description)
    .option(
      '--skip-stages <list>',
      `Comma-separated list of exact stages to skip (${validStages.join(', ')})`,
    )
    .option(
      '--stages <list>',
      `Comma-separated list of exact stages to run, skipping every other stage. Cannot be combined with --categories or --skip-stages (${validStages.join(', ')})`,
    )
    .option(
      '--restart-from-stage <stage>',
      `Restart from this stage: discard its results and all later stages' results, then re-run them; earlier stages' results are preserved (${validStages.join(', ')})`,
    )
    .option('--viewport <label>', VIEWPORT_OPTION_DESCRIPTION)
    .option('--results-dir <path>', RESULTS_DIR_OPTION_DESCRIPTION)
    .option('--report-only', 'Re-render the HTML report from existing compare-results/ stage outcomes without re-running engines. Complements --skip-report for sharded CI assembly.', false)
    .option('--skip-report', 'Run the engines but do not produce the top-level report.html / report.json. Intended for CI shards; engine errors are persisted so a later --report-only run can include them.', false)
    .option('--skip-html-report', 'Write report.json but no HTML files. For CI: the exit code and --retry-failed work as usual. A later --report-only run can still build the HTML reports, without links to the per-test HTML files.', false)
    .option('--retry-failed', RETRY_FAILED_OPTION_DESCRIPTION, false)
    .option('--burn <number>', BURN_OPTION_DESCRIPTION)
    .option('--seconds-to-settle-after-test <seconds>', SETTLE_AFTER_TEST_OPTION_DESCRIPTION)
    .action(async function (this: Command) {
      const opts = this.opts();
      const configPath = opts.config ?? findAbTestsConfig();
      if (!configPath) {
        throw new Error(
          'No abtests.config.ts found — it is required. ' +
          'Run `shaka-perf init` to create one, or pass --config <path>.',
        );
      }
      await withAbTestsConfigPath(configPath, async () => {
        const settleAfterTestMs = parseSettleAfterTestOption(opts.secondsToSettleAfterTest);
        const config = withSettleInTimeout(
          buildAbTestsConfig(await loadAbTestsConfig(configPath)),
          settleAfterTestMs,
        );
        const viewportsFilter = selectedViewportFilter(opts.viewport, config);
        const burn = parseBurnOption(opts.burn);
        // Burn replaces retries, visreg's best-of-N included — the visreg
        // stage zeroes compareRetries off `runtime.burn`.
        const pipeline = createComparePipeline(
          comparePipelineConfigFromAbTests(config, {
            testPathPattern: opts.testPathPattern ?? config.shared.testPathPattern,
          }),
        );
        const runFilter = resolveRunFilter({
          retryFailed: opts.retryFailed === true,
          reportOnly: opts.reportOnly === true,
          filter: opts.filter ?? config.shared.filter,
          resultsRoot: resultsRootFor(process.cwd(), pipeline, opts.resultsDir),
        });
        if ('nothingToRetry' in runFilter) return;
        const restartFromStage = opts.restartFromStage;
        const result = await runPipeline(pipeline, {
          config,
          resultsDir: opts.resultsDir,
          viewportsFilter: opts.reportOnly ? undefined : viewportsFilter,
          preserveOtherViewports: viewportsFilter !== undefined,
          controlURL: opts.controlURL ?? config.shared.controlURL,
          experimentURL: opts.experimentURL ?? config.shared.experimentURL,
          testPathPattern: opts.testPathPattern ?? config.shared.testPathPattern,
          filter: runFilter.filter,
          // --categories always carries its default; only a typed value conflicts with --stages.
          categories: opts.stages != null && this.getOptionValueSource('categories') === 'default'
            ? undefined
            : opts.categories,
          skipStages: opts.skipStages,
          stages: opts.stages,
          restartFromStage,
          reportOnly: opts.reportOnly === true,
          skipReport: opts.skipReport === true,
          skipHtmlReport: opts.skipHtmlReport === true,
          headed: opts.headed === true,
          burn,
          settleAfterTestMs,
        });
        printReportSummary(result);
        reportPipelineFailure(result);
      });
    });
  addCompareMeasurementOptions(compare, {
    defaults: optionDefaults,
    categoriesDefault: validCategories.join(','),
  });
  compare.addHelpText('after', `

# For AI
  when analyzing performance regressions, read:
    compare-results/<test>-<viewport>-<hash>/artifacts/perf-low-noise/the_only_file_ai_needs_to_analyze.diff
  The rest of the perf artifacts are optimized for humans.
`);
  return compare;
}
