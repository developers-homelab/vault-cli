import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConfigError } from '../../src/config/schema.js';
import { ConfigStore } from '../../src/config/store.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const STORE_MODULE_URL = pathToFileURL(
  path.resolve(THIS_DIR, '..', '..', 'src', 'config', 'store.js'),
).href;

test('ConfigStore treats missing file as empty and preserves corrupted/newer files without overwriting', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-store-'));
  try {
    const store = new ConfigStore(tempDir);
    const initial = await store.readConfig();
    assert.equal(initial.version, 1);
    assert.deepEqual(Object.keys(initial.instances), []);

    // Write corrupted file and confirm it is rejected and preserved verbatim.
    await fs.mkdir(tempDir, { recursive: true });
    const rawCorrupted = '{not valid json';
    await fs.writeFile(store.paths.configFile, rawCorrupted, 'utf8');
    await assert.rejects(() => store.readConfig(), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'CONFIG_CORRUPTED';
    });
    assert.equal(await fs.readFile(store.paths.configFile, 'utf8'), rawCorrupted);

    // Unsupported future version is rejected and preserved verbatim.
    const rawFuture = JSON.stringify({ version: 99, instances: {} });
    await fs.writeFile(store.paths.configFile, rawFuture, 'utf8');
    await assert.rejects(() => store.readConfig(), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'CONFIG_UNSUPPORTED_VERSION';
    });
    assert.equal(await fs.readFile(store.paths.configFile, 'utf8'), rawFuture);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('ConfigStore sets restrictive permissions on created config directory and file', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-perms-'));
  const configDir = path.join(tempDir, 'vault-cli-cfg');
  try {
    const store = new ConfigStore(configDir);
    await store.updateConfig((cfg) => {
      cfg.instances.staging = { url: 'https://vault.example.com' };
      cfg.currentInstance = 'staging';
    });

    const dirStat = await fs.stat(configDir);
    const fileStat = await fs.stat(store.paths.configFile);
    assert.equal(dirStat.isDirectory(), true);
    assert.equal(fileStat.isFile(), true);

    if (process.platform !== 'win32') {
      assert.equal(dirStat.mode & 0o777, 0o700);
      assert.equal(fileStat.mode & 0o777, 0o600);
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('ConfigStore handles concurrent multi-process updates without losing instances', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-lock-'));
  try {
    const workerCount = 6;
    const workerScriptPath = path.join(tempDir, 'worker.mjs');
    const workerScript = `
      import { ConfigStore } from ${JSON.stringify(STORE_MODULE_URL)};
      const dir = process.argv[2];
      const idx = process.argv[3];
      const store = new ConfigStore(dir);
      await store.updateConfig((cfg) => {
        cfg.instances['inst-' + idx] = { url: 'https://vault-' + idx + '.example.com' };
      });
    `;
    await fs.writeFile(workerScriptPath, workerScript, 'utf8');

    const children = Array.from({ length: workerCount }, (_, idx) => {
      return new Promise<void>((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [workerScriptPath, tempDir, String(idx)],
          { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
        );
        let stderr = '';
        child.stderr.on('data', (d) => {
          stderr += String(d);
        });
        child.once('error', reject);
        child.once('close', (code) => {
          if (code !== 0) {
            reject(new Error(`Worker ${idx} exited with ${code}: ${stderr}`));
          } else {
            resolve();
          }
        });
      });
    });

    await Promise.all(children);

    const finalConfig = await new ConfigStore(tempDir).readConfig();
    for (let idx = 0; idx < workerCount; idx += 1) {
      const key = `inst-${idx}`;
      assert.equal(finalConfig.instances[key]?.url, `https://vault-${idx}.example.com`);
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
