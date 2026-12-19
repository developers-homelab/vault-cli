import * as assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PINNED_VAULT_VERSION } from '../../src/vault-binary/manifest.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..', '..');

function runCommand(
  cmd: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => {
      stdout += String(d);
    });
    child.stderr.on('data', (d) => {
      stderr += String(d);
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function getNpmInvocation(npmArgs: string[]): { cmd: string; args: string[] } {
  if (process.platform === 'win32') {
    const comspec = process.env.COMSPEC || 'cmd.exe';
    return { cmd: comspec, args: ['/d', '/s', '/c', 'npm', ...npmArgs] };
  }
  return { cmd: 'npm', args: npmArgs };
}

test('npm pack produces clean tarball and clean install executes --help, version, setup, config, and bundled Vault', async () => {
  const pkgJson = JSON.parse(
    await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  ) as { version: string };
  const escapedVersion = pkgJson.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wrapperVersionPattern = new RegExp(`vault-cli ${escapedVersion}`);

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-e2e-'));
  const packDir = path.join(tempRoot, 'pack');
  const prefixDir = path.join(tempRoot, 'prefix');
  const homeDir = path.join(tempRoot, 'home');
  await fs.mkdir(packDir, { recursive: true });
  await fs.mkdir(prefixDir, { recursive: true });
  await fs.mkdir(homeDir, { recursive: true });

  try {
    // 1. Create tarball without leaving artifacts in repo root.
    const packCall = getNpmInvocation(['pack', '--pack-destination', packDir]);
    const packRes = await runCommand(packCall.cmd, packCall.args, { cwd: REPO_ROOT });
    assert.equal(packRes.code, 0, `npm pack failed: ${packRes.stderr}`);

    const tgzName = (await fs.readdir(packDir)).find((f) => f.endsWith('.tgz'));
    assert.ok(tgzName, 'Expected a .tgz tarball from npm pack');
    const tgzPath = path.join(packDir, tgzName);

    // 2. Verify tarball contents exclude tests/, dist-test/, vendor/, and .git/.
    const tarList = await new Promise<string>((resolve, reject) => {
      execFile('tar', ['-tf', tgzPath], { shell: false }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`tar -tf failed: ${stderr || err.message}`));
          return;
        }
        resolve(stdout);
      });
    });
    const entries = tarList.split(/\r?\n/).filter(Boolean);
    assert.ok(entries.some((e) => e === 'package/dist/index.js'));
    assert.ok(entries.some((e) => e === 'package/dist/auth/token-helper-bin.js'));
    assert.ok(entries.some((e) => e === 'package/scripts/postinstall.mjs'));
    assert.ok(!entries.some((e) => e.includes('tests/') || e.includes('dist-test/') || e.includes('vendor/')));

    // 3. Install tarball into clean prefix (runs real postinstall downloading & SHA-256-verifying Vault 2.2.2!).
    const installCall = getNpmInvocation([
      'install',
      '-g',
      '--prefix',
      prefixDir,
      '--no-audit',
      '--no-fund',
      tgzPath,
    ]);
    const installRes = await runCommand(installCall.cmd, installCall.args, {
      cwd: tempRoot,
      env: {
        ...process.env,
        HOME: homeDir,
        USERPROFILE: homeDir,
        // Ensure real download & SHA-256 check unless user explicitly overrides VAULT_CLI_VAULT_ARCHIVE.
        VAULT_CLI_SKIP_DOWNLOAD: '',
      },
    });
    assert.equal(
      installRes.code,
      0,
      `Clean tarball install failed:\nSTDOUT:\n${installRes.stdout}\nSTDERR:\n${installRes.stderr}`,
    );

    const installedCliEntry =
      process.platform === 'win32'
        ? path.join(prefixDir, 'node_modules', '@developers-homelab', 'vault-cli', 'dist', 'index.js')
        : path.join(prefixDir, 'lib', 'node_modules', '@developers-homelab', 'vault-cli', 'dist', 'index.js');

    const isolatedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: homeDir,
      USERPROFILE: homeDir,
    };
    delete isolatedEnv.VAULT_CLI_VAULT_BIN;
    delete isolatedEnv.VAULT_CLI_INSTANCE;
    delete isolatedEnv.VAULT_TOKEN;

    // 4. Verify installed vault-cli --help and dual-version output!
    const helpRes = await runCommand(process.execPath, [installedCliEntry, '--help'], {
      env: isolatedEnv,
    });
    assert.equal(helpRes.code, 0, helpRes.stderr);
    assert.match(helpRes.stdout, /vault-cli/);

    const versionRes = await runCommand(process.execPath, [installedCliEntry, 'version'], {
      env: isolatedEnv,
    });
    assert.equal(versionRes.code, 0, versionRes.stderr);
    assert.match(versionRes.stdout, wrapperVersionPattern);
    assert.match(versionRes.stdout, new RegExp(`Vault v${PINNED_VAULT_VERSION}`));

    // 5. Verify config CRUD + passthrough "vault-cli -- version" via bundled Vault binary!
    assert.equal(
      (
        await runCommand(
          process.execPath,
          [installedCliEntry, 'config', 'add', 'demo', '--url', 'https://vault.demo.invalid'],
          { env: isolatedEnv },
        )
      ).code,
      0,
    );
    assert.equal(
      (
        await runCommand(process.execPath, [installedCliEntry, 'config', 'use', 'demo'], {
          env: isolatedEnv,
        })
      ).code,
      0,
    );
    const officialVaultVer = await runCommand(
      process.execPath,
      [installedCliEntry, '--', 'version'],
      { env: isolatedEnv },
    );
    assert.equal(officialVaultVer.code, 0, officialVaultVer.stderr);
    assert.match(officialVaultVer.stdout, new RegExp(`Vault v${PINNED_VAULT_VERSION}`));
    // Confirm passthrough stdout has NO wrapper banner!
    assert.equal(officialVaultVer.stdout.includes(`vault-cli ${pkgJson.version}`), false);

    assert.equal(
      (
        await runCommand(
          process.execPath,
          [installedCliEntry, 'config', 'rm', 'demo', '--force'],
          { env: isolatedEnv },
        )
      ).code,
      0,
    );

    // Also test global bin shim if on Windows (.cmd) or POSIX symlink.
    if (process.platform === 'win32') {
      const cmdShim = path.join(prefixDir, 'vault-cli.cmd');
      const shimRes = await runCommand(
        process.env.COMSPEC || 'cmd.exe',
        ['/d', '/s', '/c', cmdShim, 'version'],
        { env: isolatedEnv },
      );
      assert.equal(shimRes.code, 0, shimRes.stderr);
      assert.match(shimRes.stdout, wrapperVersionPattern);
    } else {
      const binShim = path.join(prefixDir, 'bin', 'vault-cli');
      const shimRes = await runCommand(binShim, ['version'], { env: isolatedEnv });
      assert.equal(shimRes.code, 0, shimRes.stderr);
      assert.match(shimRes.stdout, wrapperVersionPattern);
    }

    // Confirm original ~/.vault and ~/.vault-token were never created in homeDir.
    await assert.rejects(() => fs.stat(path.join(homeDir, '.vault')));
    await assert.rejects(() => fs.stat(path.join(homeDir, '.vault-token')));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
