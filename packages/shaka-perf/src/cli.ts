#!/usr/bin/env node
/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */


import { Command } from 'commander';
import { createAuditCommand } from './audit/program';
import { createServersCommand } from './twin-servers/program';
import { createCompareCommand } from './compare/cli/program';
import { createBisectCommand } from './compare/bisect/cli';
import { createInitCommand } from './compare/cli/init';
import { getCompareMeasurementOptionDefaults } from './compare/cli/shared-options';
import { getCLIDefaultsFromConfig } from './cli-defaults';
import { createDiscoverAbtestsCommand } from './discover-abtests/cli/program';
import { createListTestsCommand } from './list-tests/program';
import { createProcessesCommand, markCurrentProcess } from './processes/program';
import { createWarmEmailCommand } from './warm-email/program';
import { createColdEmailCommand } from './cold-email/program';
import { createClientReportCommand } from './warm-email/client-report-program';
import { createTroubleshootCommand } from './troubleshoot/program';

const { version } = require('../package.json');

// Publish before loading user tests so shaka-shared can check runner compatibility.
process.env.SHAKA_PERF_VERSION = version;
markCurrentProcess();

async function main(): Promise<void> {
  const program = new Command();
  program
    .name('shaka-perf')
    .description('Frontend performance testing toolkit for web applications')
    .version(`shaka-perf v${version}`, '--version', 'Show version');

  const auditURLDefault = await getCLIDefaultsFromConfig(
    process.argv,
    (c) => c.shared.experimentURL,
  );
  const compareOptionDefaults = await getCompareMeasurementOptionDefaults(process.argv);
  const compareCmd = createCompareCommand(compareOptionDefaults);
  const troubleshootCmd = await createTroubleshootCommand();
  const auditCmd = createAuditCommand({ urlDefault: auditURLDefault });

  for (const cmd of [
    createInitCommand(),
    compareCmd,
    troubleshootCmd,
    createBisectCommand({ optionDefaults: compareOptionDefaults }),
    auditCmd,
    createDiscoverAbtestsCommand(),
    createListTestsCommand(),
    createServersCommand(),
    createProcessesCommand(),
    createWarmEmailCommand(),
    createColdEmailCommand(),
    createClientReportCommand(),
  ]) {
    program.addCommand(cmd);
  }

  await program.parseAsync();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
