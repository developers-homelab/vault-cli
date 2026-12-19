import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const targetDir = process.argv[2];
if (!targetDir) {
  console.error('Usage: node scripts/run-tests.mjs <dir>');
  process.exit(1);
}

const absDir = path.resolve(targetDir);
const files = fs
  .readdirSync(absDir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.test.js'))
  .map((entry) => path.join(absDir, entry.name))
  .sort();

if (files.length === 0) {
  console.error(`No *.test.js files found in ${absDir}`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], {
  stdio: 'inherit',
  shell: false,
});

process.exit(result.status ?? 1);
