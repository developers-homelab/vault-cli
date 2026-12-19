import * as assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeCredentialScope } from '../../src/auth/credential-key.js';
import { KeyringCredentialStore } from '../../src/auth/credential-store.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..', '..');
const DIST_CLI = path.join(REPO_ROOT, 'dist', 'index.js');

const RUNESTONE_DOMAIN = process.env.RUNESTONE_DOMAIN ?? 'local.developers-homelab.net';
const RUNESTONE_VAULT_A =
  process.env.VAULT_TEST_A_URL ?? `https://vault-server-a.${RUNESTONE_DOMAIN}`;
const RUNESTONE_VAULT_B =
  process.env.VAULT_TEST_B_URL ?? `https://vault-server-b.${RUNESTONE_DOMAIN}`;
const RUNESTONE_TOKEN_A =
  process.env.VAULT_TEST_A_ROOT_TOKEN ?? 'vault-server-test-root-token-a';
const RUNESTONE_TOKEN_B =
  process.env.VAULT_TEST_B_ROOT_TOKEN ?? 'vault-server-test-root-token-b';

function findLocalVaultBinary(): string | undefined {
  const candidates: string[] = [];
  if (process.env.VAULT_CLI_VAULT_BIN) {
    candidates.push(process.env.VAULT_CLI_VAULT_BIN);
  }
  const binName = process.platform === 'win32' ? 'vault.exe' : 'vault';
  candidates.push(path.join(REPO_ROOT, 'vendor', 'bin', binName));
  if (process.platform === 'win32') {
    candidates.push('C:\\ProgramData\\chocolatey\\lib\\vault\\tools\\vault.exe');
    candidates.push('C:\\ProgramData\\chocolatey\\bin\\vault.exe');
  } else {
    candidates.push('/usr/local/bin/vault', '/usr/bin/vault', '/opt/homebrew/bin/vault');
  }

  for (const candidate of candidates) {
    try {
      if (fsSync.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // keep checking
    }
  }
  return undefined;
}

function runCliProcess(
  args: string[],
  env: NodeJS.ProcessEnv,
  stdinInput?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [DIST_CLI, ...args], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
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
    if (stdinInput !== undefined) {
      child.stdin.end(stdinInput);
    } else {
      child.stdin.end();
    }
  });
}

async function isRunestoneVaultReachable(vaultBin: string, url: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      vaultBin,
      ['status'],
      {
        shell: false,
        timeout: 4000,
        windowsHide: true,
        env: { ...process.env, VAULT_ADDR: url },
      },
      (err) => {
        resolve(!err);
      },
    );
  });
}

test('real Vault CLI executes generated token-helper(.cmd) with OS keyring isolation', async (t) => {
  const vaultBin = findLocalVaultBinary();
  if (!vaultBin) {
    t.skip('No local Vault CLI binary found to run real token_helper test');
    return;
  }

  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-real-'));
  // Use unique test URLs so keyring keys never collide with real user credentials.
  const uniqueSuffix = `${Date.now()}-${process.pid}`;
  const urlA = `https://iso-a-${uniqueSuffix}.invalid`;
  const urlB = `https://iso-b-${uniqueSuffix}.invalid`;
  const scopeA = computeCredentialScope(urlA);
  const scopeB = computeCredentialScope(urlB);
  const keyring = new KeyringCredentialStore({ env: process.env, platform: process.platform });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tempHome,
    USERPROFILE: tempHome,
    VAULT_CLI_VAULT_BIN: vaultBin,
  };
  delete env.VAULT_TOKEN;
  delete env.VAULT_ADDR;
  delete env.VAULT_NAMESPACE;
  delete env.VAULT_CONFIG_PATH;
  delete env.VAULT_CLI_INSTANCE;

  try {
    // Confirm keyring availability on this host; skip cleanly only on headless CI without Secret Service.
    try {
      await keyring.store(scopeA, 'probe-token-a');
      await keyring.store(scopeB, 'probe-token-b');
    } catch (err) {
      if (process.platform === 'linux') {
        t.skip(`Linux Secret Service unavailable in CI environment: ${String(err)}`);
        return;
      }
      throw err;
    }

    assert.equal((await runCliProcess(['config', 'add', 'real-a', '--url', urlA], env)).code, 0);
    assert.equal((await runCliProcess(['config', 'add', 'real-b', '--url', urlB], env)).code, 0);

    const printA = await runCliProcess(['real-a', 'print', 'token'], env);
    assert.equal(printA.code, 0, `real-a print token stderr: ${printA.stderr}`);
    assert.equal(printA.stdout.trim(), 'probe-token-a');

    const printB = await runCliProcess(['real-b', 'print', 'token'], env);
    assert.equal(printB.code, 0, `real-b print token stderr: ${printB.stderr}`);
    assert.equal(printB.stdout.trim(), 'probe-token-b');

    // Original Vault files in isolated home must remain completely untouched.
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault')));
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault-token')));
  } finally {
    await keyring.erase(scopeA).catch(() => undefined);
    await keyring.erase(scopeB).catch(() => undefined);
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});

test('real Runestone dual HTTPS Vault servers end-to-end multi-instance login & KV isolation', async (t) => {
  const vaultBin = findLocalVaultBinary();
  if (!vaultBin) {
    t.skip('No local Vault CLI binary found');
    return;
  }

  const [reachableA, reachableB] = await Promise.all([
    isRunestoneVaultReachable(vaultBin, RUNESTONE_VAULT_A),
    isRunestoneVaultReachable(vaultBin, RUNESTONE_VAULT_B),
  ]);

  if (!reachableA || !reachableB) {
    t.skip('Runestone local dual Vault servers are not running; skipping live HTTPS integration');
    return;
  }

  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-runestone-'));
  const scopeA = computeCredentialScope(RUNESTONE_VAULT_A);
  const scopeB = computeCredentialScope(RUNESTONE_VAULT_B);
  const keyring = new KeyringCredentialStore({ env: process.env, platform: process.platform });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tempHome,
    USERPROFILE: tempHome,
    VAULT_CLI_VAULT_BIN: vaultBin,
  };
  delete env.VAULT_TOKEN;
  delete env.VAULT_ADDR;
  delete env.VAULT_NAMESPACE;
  delete env.VAULT_CONFIG_PATH;
  delete env.VAULT_CLI_INSTANCE;

  try {
    // 1. Register Runestone instances.
    assert.equal(
      (await runCliProcess(['config', 'add', 'rune-a', '--url', RUNESTONE_VAULT_A], env)).code,
      0,
    );
    assert.equal(
      (await runCliProcess(['config', 'add', 'rune-b', '--url', RUNESTONE_VAULT_B], env)).code,
      0,
    );

    // 2. Authenticate to both servers via REAL `vault login` + generated token-helper(.cmd) + OS keyring!
    const loginA = await runCliProcess(
      ['rune-a', 'login', '-no-print', '-'],
      env,
      `${RUNESTONE_TOKEN_A}\n`,
    );
    assert.equal(loginA.code, 0, `rune-a login failed: ${loginA.stderr}`);

    const loginB = await runCliProcess(
      ['rune-b', 'login', '-no-print', '-'],
      env,
      `${RUNESTONE_TOKEN_B}\n`,
    );
    assert.equal(loginB.code, 0, `rune-b login failed: ${loginB.stderr}`);

    // Verify stored tokens in OS keyring via real `vault print token` on each instance.
    assert.equal((await runCliProcess(['rune-a', 'print', 'token'], env)).stdout.trim(), RUNESTONE_TOKEN_A);
    assert.equal((await runCliProcess(['rune-b', 'print', 'token'], env)).stdout.trim(), RUNESTONE_TOKEN_B);

    // 3. Write distinct KV v2 secrets to each isolated Vault server.
    const secretPath = `secret/iso-${process.pid}`;
    const putA = await runCliProcess(
      ['rune-a', 'kv', 'put', secretPath, 'owner=server-a'],
      env,
    );
    assert.equal(putA.code, 0, `kv put A failed: ${putA.stderr}`);

    const putB = await runCliProcess(
      ['rune-b', 'kv', 'put', secretPath, 'owner=server-b'],
      env,
    );
    assert.equal(putB.code, 0, `kv put B failed: ${putB.stderr}`);

    // 4. Use persistent default switching and verify JSON stdout purity + isolation.
    assert.equal((await runCliProcess(['config', 'use', 'rune-a'], env)).code, 0);

    const [getA, getB] = await Promise.all([
      runCliProcess(['kv', 'get', '-format=json', secretPath], env),
      runCliProcess(['rune-b', 'kv', 'get', '-format=json', secretPath], env),
    ]);
    assert.equal(getA.code, 0, `kv get A failed: ${getA.stderr}`);
    assert.equal(getB.code, 0, `kv get B failed: ${getB.stderr}`);

    const jsonA = JSON.parse(getA.stdout) as { data: { data: { owner: string } } };
    const jsonB = JSON.parse(getB.stdout) as { data: { data: { owner: string } } };
    assert.equal(jsonA.data.data.owner, 'server-a');
    assert.equal(jsonB.data.data.owner, 'server-b');

    // 5. External VAULT_TOKEN (pointing to server B's token while querying server A) MUST NOT hijack A!
    const hijackAttempt = await runCliProcess(
      ['rune-a', 'kv', 'get', '-format=json', secretPath],
      { ...env, VAULT_TOKEN: RUNESTONE_TOKEN_B },
    );
    assert.equal(hijackAttempt.code, 0);
    assert.match(hijackAttempt.stderr, /VAULT_TOKEN/);
    assert.equal(hijackAttempt.stderr.includes(RUNESTONE_TOKEN_B), false);
    const hijackJson = JSON.parse(hijackAttempt.stdout) as { data: { data: { owner: string } } };
    assert.equal(hijackJson.data.data.owner, 'server-a');

    // 6. Cross-scope -address override is rejected before reaching Vault.
    const addrOverride = await runCliProcess(
      ['rune-a', 'kv', 'get', `-address=${RUNESTONE_VAULT_B}`, secretPath],
      env,
    );
    assert.notEqual(addrOverride.code, 0);

    // 7. Verify official ~/.vault and ~/.vault-token were never created.
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault')));
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault-token')));
  } finally {
    await keyring.erase(scopeA).catch(() => undefined);
    await keyring.erase(scopeB).catch(() => undefined);
    await fs.rm(tempHome, { recursive: true, force: true });
  }
});
