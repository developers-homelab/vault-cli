import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import {
  ExecutableResolutionError,
  resolveVaultExecutable,
} from '../../src/core/executable-resolver.js';
import { executeVault } from '../../src/core/vault-executor.js';

test('executeVault preserves exact argv (spaces, Unicode, JSON, "--"), stdin/stdout, and exit codes', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-exec-'));
  try {
    const mockScript = path.join(tempDir, 'mock-child.mjs');
    await fs.writeFile(
      mockScript,
      `
      let stdinText = '';
      for await (const chunk of process.stdin) {
        stdinText += chunk.toString('utf8');
      }
      const mode = process.argv[2];
      if (mode === 'exit-2') {
        process.stderr.write('vault-sealed-stderr\\n');
        process.exit(2);
      }
      process.stdout.write(JSON.stringify({
        argv: process.argv.slice(2),
        stdin: stdinText,
        vaultAddr: process.env.VAULT_ADDR ?? null
      }));
      `,
      'utf8',
    );

    const runnerPath = path.join(tempDir, 'runner.mjs');
    const runnerScript = `
      import { executeVault } from ${JSON.stringify(
        new URL('../../src/core/vault-executor.js', import.meta.url).href,
      )};
      const code = await executeVault({
        executable: process.execPath,
        args: [${JSON.stringify(mockScript)}, ...process.argv.slice(2)],
        env: { ...process.env, VAULT_ADDR: 'https://vault.test.example.com' },
      });
      process.exitCode = code;
    `;
    await fs.writeFile(runnerPath, runnerScript, 'utf8');

    const specialArgs = [
      'kv',
      'put',
      'secret/測試🔐',
      'msg=hello world 日本語',
      'payload={"nested":true,"arr":[1,2]}',
      '--',
      '-address=https://literal-after-separator',
    ];

    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          [runnerPath, ...specialArgs],
          { stdio: ['pipe', 'pipe', 'pipe'], shell: false },
        );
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
        child.stdin.end('stdin-secret-payload\n');
      },
    );

    assert.equal(result.code, 0);
    assert.equal(result.stderr, '');
    const parsed = JSON.parse(result.stdout) as {
      argv: string[];
      stdin: string;
      vaultAddr: string;
    };
    assert.deepEqual(parsed.argv, specialArgs);
    assert.equal(parsed.stdin, 'stdin-secret-payload\n');
    assert.equal(parsed.vaultAddr, 'https://vault.test.example.com');

    // Non-zero Vault exit code (e.g. exit 2 for sealed) is preserved faithfully.
    const sealedResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(
          process.execPath,
          [runnerPath, 'exit-2'],
          { stdio: ['ignore', 'pipe', 'pipe'], shell: false },
        );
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
      },
    );
    assert.equal(sealedResult.code, 2);
    assert.equal(sealedResult.stdout, '');
    assert.match(sealedResult.stderr, /vault-sealed-stderr/);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('resolveVaultExecutable rejects relative paths, .cmd wrappers, self recursion, and missing bundled binary', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-res-'));
  try {
    const cmdFile = path.join(tempDir, 'vault.cmd');
    await fs.writeFile(cmdFile, '@echo off\r\n', 'utf8');

    await assert.rejects(
      () => resolveVaultExecutable({ env: { VAULT_CLI_VAULT_BIN: cmdFile } }),
      (err: unknown) => err instanceof ExecutableResolutionError && err.code === 'VAULT_BINARY_INVALID',
    );

    await assert.rejects(
      () => resolveVaultExecutable({ env: { VAULT_CLI_VAULT_BIN: 'relative/vault' } }),
      (err: unknown) => err instanceof ExecutableResolutionError && err.code === 'VAULT_BINARY_INVALID',
    );

    const fakeSelf = path.join(tempDir, 'self-bin');
    await fs.writeFile(fakeSelf, 'binary', { mode: 0o755 });
    await assert.rejects(
      () =>
        resolveVaultExecutable({
          env: { VAULT_CLI_VAULT_BIN: fakeSelf },
          selfEntryPaths: [fakeSelf],
        }),
      (err: unknown) => err instanceof ExecutableResolutionError && err.code === 'VAULT_BINARY_INVALID',
    );

    await assert.rejects(
      () => resolveVaultExecutable({ env: {}, vendorDir: path.join(tempDir, 'missing-vendor') }),
      (err: unknown) =>
        err instanceof ExecutableResolutionError && err.code === 'VAULT_BINARY_NOT_INSTALLED',
    );
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});

test('executeVault cleanly returns 0 from child process on direct invocation', async () => {
  const code = await executeVault({
    executable: process.execPath,
    args: ['-e', 'process.exit(0)'],
    env: process.env,
  });
  assert.equal(code, 0);
});
