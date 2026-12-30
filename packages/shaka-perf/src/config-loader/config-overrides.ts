/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { AbTestDefinition } from 'shaka-shared';

/** An env var, so the processes that measure perf inherit the overrides. */
export const CONFIG_OVERRIDES_ENV = 'SHAKA_PERF_CONFIG_OVERRIDES';

export const CONFIG_OVERRIDE_COMMANDS: readonly string[] = [
  'compare', 'audit', 'bisect', 'troubleshoot', 'list-tests',
];

export const CONFIG_OVERRIDES_HELP = `
Config overrides:
  Set any abtests.config.ts option for this run after \`--\`. It wins over the
  config file and over a test's own \`config\`. Values are read as JSON, anything
  else is a string; quote JSON for the shell.
    -- visreg.maxNumDiffPixels=0 'visreg.viewports=["phone"]'
`;

export interface ConfigOverride {
  path: string[];
  value: unknown;
}

type ConfigObject = Record<string, unknown>;

/** Splits `node cli.js compare … -- a.b=c` into the command and its overrides. */
export function splitConfigOverrides(
  argv: readonly string[],
): { argv: string[]; overrides: ConfigOverride[] } {
  const separator = argv.indexOf('--');
  const [command, firstArgument] = argv.slice(2);
  // `troubleshoot eval page -- <expression>` runs no test, so its `--` is plain argument syntax.
  const isAttachCommand = command === 'troubleshoot' && !firstArgument?.startsWith('-');
  if (separator === -1 || !CONFIG_OVERRIDE_COMMANDS.includes(command ?? '') || isAttachCommand) {
    return { argv: [...argv], overrides: [] };
  }
  return {
    argv: argv.slice(0, separator),
    overrides: argv.slice(separator + 1).map(parseConfigOverride),
  };
}

function parseConfigOverride(text: string): ConfigOverride {
  const equals = text.indexOf('=');
  const path = text.slice(0, Math.max(equals, 0)).split('.');
  if (path.some((key) => key === '')) {
    throw new Error(`Invalid config override "${text}": expected section.option=value, e.g. visreg.maxNumDiffPixels=0`);
  }
  return { path, value: parseValue(text.slice(equals + 1)) };
}

function parseValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function configOverrides(): ConfigOverride[] {
  return JSON.parse(process.env[CONFIG_OVERRIDES_ENV] ?? '[]') as ConfigOverride[];
}

export function applyOverridesToFileConfig(config: ConfigObject): ConfigObject {
  return configOverrides().reduce((result, { path, value }) => withValueAt(result, path, value), config);
}

/** Replaces only what the test sets itself: everything else it takes from the file config. */
export function applyOverridesToTest(test: AbTestDefinition): AbTestDefinition {
  if (!test.config) return test;
  const config = configOverrides()
    .filter(({ path }) => isSetAt(test.config, path))
    .reduce((result, { path, value }) => withValueAt(result, path, value), test.config as ConfigObject);
  return { ...test, config };
}

function isSetAt(config: unknown, path: readonly string[]): boolean {
  return path.reduce((value, key) => (value as ConfigObject | null | undefined)?.[key], config) !== undefined;
}

function withValueAt(
  config: ConfigObject,
  [key, ...rest]: readonly string[],
  value: unknown,
): ConfigObject {
  if (rest.length === 0) return { ...config, [key]: value };
  const child = config[key] ?? {};
  if (typeof child !== 'object' || Array.isArray(child)) {
    throw new Error(`Invalid config override: "${key}" has no options inside it. Set its whole value instead`);
  }
  return { ...config, [key]: withValueAt(child as ConfigObject, rest, value) };
}
