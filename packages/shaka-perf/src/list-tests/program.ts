/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import * as path from 'node:path';
import { Command } from 'commander';
import type { AbTestDefinition } from 'shaka-shared';
import { withAbTestsConfigPath } from '../effective-config';
import { findAbTestsConfig, loadAbTestsConfig, loadTests } from '../config-loader';
import { buildAbTestsConfig } from '../config';

export function formatTest({ name, startingPath, file, line }: AbTestDefinition): string {
  const source = file ? `${path.relative(process.cwd(), file)}:${line}` : 'unknown file';
  return `${name}\n    ${startingPath}  (${source})`;
}

export function createListTestsCommand(): Command {
  return new Command('list-tests')
    .description(
      'List the tests a run with the same --testPathPattern and --filter would select. ' +
      'Opens no browser and does not wait for a running measurement.',
    )
    .option('-c, --config <path>', 'Path to abtests.config.ts (default: cwd lookup)')
    .option('--testPathPattern <regex>', 'Regex pattern to filter discovered .abtest.ts/.abtest.js files (like Jest)')
    .option(
      '--filter <value>',
      'Regex/substring to filter tests by name (comma-separated for multiple), OR a path to a single .abtest.ts/.abtest.js file',
    )
    .action(async (opts: { config?: string; testPathPattern?: string; filter?: string }) => {
      const configPath = opts.config ?? findAbTestsConfig();
      if (!configPath) {
        throw new Error(
          'No abtests.config.ts found. Run `shaka-perf init` to create one, or pass --config <path>.',
        );
      }
      await withAbTestsConfigPath(configPath, async () => {
        const { shared } = buildAbTestsConfig(await loadAbTestsConfig(configPath));
        const tests = await loadTests({
          testPathPattern: opts.testPathPattern ?? shared.testPathPattern,
          filter: opts.filter ?? shared.filter,
        });
        for (const test of tests) console.log(formatTest(test));
        console.log(`${tests.length} test(s)`);
      });
    });
}
