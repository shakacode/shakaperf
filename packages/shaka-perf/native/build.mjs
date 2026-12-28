/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

// node-gyp 13 cannot unpack downloaded headers under Yarn: tar 8 calls
// FileHandle.utimes, which Yarn's fs layer lacks. Use the headers shipped with Node.
const nodeDir = path.resolve(process.execPath, '../..');
const args = ['rebuild'];
if (existsSync(path.join(nodeDir, 'include/node/node_api.h'))) args.push(`--nodedir=${nodeDir}`);

const { status, error } = spawnSync('node-gyp', args, { stdio: 'inherit' });
if (error) throw error;
process.exit(status ?? 1);
