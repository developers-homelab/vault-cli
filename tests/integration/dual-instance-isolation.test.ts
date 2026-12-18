import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CredentialStoreError,
  KeyringCredentialStore,
  type CredentialStore,
  type KeyringAdapter,
} from '../../src/auth/credential-store.js';
import { runTokenHelper } from '../../src/auth/token-helper.js';
import type { ExecutionContext } from '../../src/core/execution-types.js';
import { runCli } from '../../src/index.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..', '..');
const BUILT_HELPER_SCRIPT = path.join(REPO_ROOT, 'dist', 'auth', 'token-helper-bin.js');

function createIsolatedMemoryStore(): CredentialStore {
  const map = new Map<string, string>();
  const adapter: KeyringAdapter = {
    getPassword(service, key) {
      return map.get(`${service}::${key}`) ?? null;
    },
    setPassword(service, key, value) {
      map.set(`${service}::${key}`, value);
    },
    deletePassword(service, key) {
      return map.delete(`${service}::${key}`);
    },
  };
  return new KeyringCredentialStore({ adapter });
}

async function invokeCli(
  argv: string[],
  opts: {
    configDir: string;
    env: NodeJS.ProcessEnv;
    credentialStore: CredentialStore;
    vaultExecutor: (ctx: ExecutionContext) => Promise<number>;
    isInteractive?: boolean;
    promptConfirm?: () => Promise<boolean>;
  },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdoutStream = new PassThrough();
  const stderrStream = new PassThrough();
  let stdout = '';
  let stderr = '';
  stdoutStream.on('data', (c) => {
    stdout += String(c);
  });
  stderrStream.on('data', (c) => {
    stderr += String(c);
  });

  const code = await runCli(argv, {
    configDir: opts.configDir,
    env: opts.env,
    helperScriptPath: BUILT_HELPER_SCRIPT,
    isInteractive: opts.isInteractive ?? false,
    stdout: stdoutStream,
    stderr: stderrStream,
    credentialStore: opts.credentialStore,
    vaultExecutor: opts.vaultExecutor,
    ...(opts.promptConfirm ? { promptConfirm: opts.promptConfirm } : {}),
  });

  return { code, stdout, stderr };
}

test('dual-instance isolation covers login, default switching, scope modification, removal, overrides, and zero ~/.vault leakage', async () => {
  const tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-dual-'));
  const configDir = path.join(tempHome, '.vault-cli');
  const fakeVaultBin = path.join(tempHome, process.platform === 'win32' ? 'fake-vault.exe' : 'fake-vault');
  await fs.writeFile(fakeVaultBin, 'dummy-binary', { mode: 0o755 });

  const credentialStore = createIsolatedMemoryStore();
  const baseEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '',
    HOME: tempHome,
    USERPROFILE: tempHome,
    SYSTEMROOT: process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    VAULT_CLI_VAULT_BIN: fakeVaultBin,
  };

  const serverTokens = new Map<string, string>();

  const mockExecutor = async (ctx: ExecutionContext): Promise<number> => {
    assert.equal(ctx.env.VAULT_CONFIG_PATH, path.join(configDir, 'vault.hcl'));
    assert.equal('VAULT_TOKEN' in ctx.env, false);

    // Confirm vault.hcl exists and does NOT create ~/.vault or ~/.vault-token in tempHome.
    const hclText = await fs.readFile(ctx.env.VAULT_CONFIG_PATH!, 'utf8');
    assert.match(hclText, /token_helper\s*=/);

    const addr = ctx.env.VAULT_ADDR!;
    const ns = ctx.env.VAULT_NAMESPACE ?? '';
    const serverKey = `${addr}|${ns}`;

    if (ctx.args[0] === 'login') {
      const tokenToMint = `hvs.token-for-${addr}-${ns || 'root'}`;
      serverTokens.set(serverKey, tokenToMint);
      return await runTokenHelper({
        action: 'store',
        env: ctx.env,
        readStdin: async () => `${tokenToMint}\n`,
        writeStdout: () => undefined,
        writeStderr: () => undefined,
        store: credentialStore,
      });
    }

    if (ctx.args[0] === 'kv' && ctx.args[1] === 'get') {
      let fetched = '';
      const code = await runTokenHelper({
        action: 'get',
        env: ctx.env,
        readStdin: async () => '',
        writeStdout: (c) => {
          fetched += c;
        },
        writeStderr: () => undefined,
        store: credentialStore,
      });
      if (code !== 0) {
        return code;
      }
      if (!fetched || fetched !== serverTokens.get(serverKey)) {
        return 2;
      }
      return 0;
    }

    return 0;
  };

  try {
    // 1. Add A and B (B with namespace).
    assert.equal(
      (
        await invokeCli(['config', 'add', 'inst-a', '--url', 'https://a.example.com'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: mockExecutor,
        })
      ).code,
      0,
    );
    assert.equal(
      (
        await invokeCli(
          ['config', 'add', 'inst-b', '--url', 'https://b.example.com', '--namespace', '/team-b/'],
          {
            configDir,
            env: baseEnv,
            credentialStore,
            vaultExecutor: mockExecutor,
          },
        )
      ).code,
      0,
    );

    // 2. Login to A and B independently.
    assert.equal(
      (
        await invokeCli(['inst-a', 'login'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: mockExecutor,
        })
      ).code,
      0,
    );
    assert.equal(
      (
        await invokeCli(['inst-b', 'login'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: mockExecutor,
        })
      ).code,
      0,
    );

    // 3. Switch default between A and B and verify isolated token retrieval + concurrent calls.
    assert.equal(
      (
        await invokeCli(['config', 'use', 'inst-a'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: mockExecutor,
        })
      ).code,
      0,
    );

    const [resA, resB] = await Promise.all([
      invokeCli(['kv', 'get', 'secret/a'], {
        configDir,
        env: baseEnv,
        credentialStore,
        vaultExecutor: mockExecutor,
      }),
      invokeCli(['inst-b', 'kv', 'get', 'secret/b'], {
        configDir,
        env: baseEnv,
        credentialStore,
        vaultExecutor: mockExecutor,
      }),
    ]);
    assert.equal(resA.code, 0);
    assert.equal(resB.code, 0);

    // 4. External VAULT_TOKEN is ignored with non-sensitive stderr warning.
    const secretExternalToken = 'hvs.external-leak-check-99999';
    const extRes = await invokeCli(['kv', 'get', 'secret/a'], {
      configDir,
      env: { ...baseEnv, VAULT_TOKEN: secretExternalToken },
      credentialStore,
      vaultExecutor: mockExecutor,
    });
    assert.equal(extRes.code, 0);
    assert.match(extRes.stderr, /VAULT_TOKEN/);
    assert.equal(extRes.stderr.includes(secretExternalToken), false);

    // 5. Cross-scope flags rejected even with "--" passthrough.
    const blockedFlagRes = await invokeCli(
      ['--', 'status', '-address=https://b.example.com'],
      {
        configDir,
        env: baseEnv,
        credentialStore,
        vaultExecutor: mockExecutor,
      },
    );
    assert.notEqual(blockedFlagRes.code, 0);

    // 6. Modifying A's URL clears A's old cached token and NEVER migrates it to new URL!
    const modRes = await invokeCli(['config', 'modify', 'inst-a', '--url', 'https://a-new.example.com'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: mockExecutor,
    });
    assert.equal(modRes.code, 0);
    assert.match(modRes.stderr, /not migrated|不會自動搬移|移行されません/i);

    // Reading A after URL change fails because A has no token for the new scope!
    const afterModGet = await invokeCli(['inst-a', 'kv', 'get', 'secret/a'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: mockExecutor,
    });
    assert.equal(afterModGet.code, 2);

    // 7. Non-interactive config rm without --force fails; with --force clears default without selecting B.
    const nonInteractiveRm = await invokeCli(['config', 'rm', 'inst-a'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: mockExecutor,
      isInteractive: false,
    });
    assert.notEqual(nonInteractiveRm.code, 0);

    const forcedRm = await invokeCli(['config', 'rm', 'inst-a', '--force'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: mockExecutor,
      isInteractive: false,
    });
    assert.equal(forcedRm.code, 0);

    // Confirm no default remains (no auto-fallback to inst-b).
    const noDefaultRes = await invokeCli(['status'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: mockExecutor,
    });
    assert.notEqual(noDefaultRes.code, 0);

    // 8. Token helper failure fails closed without touching ~/.vault or ~/.vault-token.
    const unavailableStore: CredentialStore = {
      async get() {
        throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Backend locked');
      },
      async store() {
        throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Backend locked');
      },
      async erase() {
        throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Backend locked');
      },
    };
    const helperFailCode = await runTokenHelper({
      action: 'get',
      env: { VAULT_CLI_CREDENTIAL_SCOPE: 'a'.repeat(64) },
      readStdin: async () => '',
      writeStdout: () => undefined,
      writeStderr: () => undefined,
      store: unavailableStore,
    });
    assert.equal(helperFailCode, 1);

    // Verify original ~/.vault and ~/.vault-token were never created.
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault')));
    await assert.rejects(() => fs.stat(path.join(tempHome, '.vault-token')));

    // 9. Per-instance default login parameters: config add, ls LOGIN column, auto-injection, modify, clear, secret block.
    const recordedLoginArgs: string[][] = [];
    const recordingExecutor = async (ctx: ExecutionContext): Promise<number> => {
      recordedLoginArgs.push([...ctx.args]);
      return 0;
    };

    // Reject storing secret login parameter.
    const secretParamRes = await invokeCli(
      [
        'config',
        'add',
        'oidc-inst',
        '--url',
        'https://oidc.example.com',
        '--method',
        'oidc',
        '--auth-param',
        'password=secret',
      ],
      { configDir, env: baseEnv, credentialStore, vaultExecutor: recordingExecutor },
    );
    assert.notEqual(secretParamRes.code, 0);

    // Add instance with non-secret OIDC login defaults.
    assert.equal(
      (
        await invokeCli(
          [
            'config',
            'add',
            'oidc-inst',
            '--url',
            'https://oidc.example.com',
            '--method',
            'oidc',
            '--role',
            'authentik',
            '--auth-param',
            'port=8250',
          ],
          { configDir, env: baseEnv, credentialStore, vaultExecutor: recordingExecutor },
        )
      ).code,
      0,
    );

    const lsOut = await invokeCli(['config', 'ls'], {
      configDir,
      env: baseEnv,
      credentialStore,
      vaultExecutor: recordingExecutor,
    });
    assert.equal(lsOut.code, 0);
    assert.match(lsOut.stdout, /oidc \(role=authentik, port=8250\)/);

    // Running `vault-cli oidc-inst login -no-print` injects defaults with Go flags before positionals.
    assert.equal(
      (
        await invokeCli(['oidc-inst', 'login', '-no-print'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.deepEqual(recordedLoginArgs.at(-1), [
      'login',
      '-method=oidc',
      '-no-print',
      'role=authentik',
      'port=8250',
    ]);

    // Overriding role on CLI replaces default role; switching method skips injection.
    assert.equal(
      (
        await invokeCli(['oidc-inst', 'login', 'role=custom'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.deepEqual(recordedLoginArgs.at(-1), ['login', '-method=oidc', 'port=8250', 'role=custom']);

    assert.equal(
      (
        await invokeCli(['oidc-inst', 'login', '-method=token', '-'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.deepEqual(recordedLoginArgs.at(-1), ['login', '-method=token', '-']);

    // Modify --role only does NOT clear token; --clear-login stops default injection.
    assert.equal(
      (
        await invokeCli(['config', 'modify', 'oidc-inst', '--role', 'admins'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.equal(
      (
        await invokeCli(['oidc-inst', 'login'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.deepEqual(recordedLoginArgs.at(-1), [
      'login',
      '-method=oidc',
      'role=admins',
      'port=8250',
    ]);

    assert.equal(
      (
        await invokeCli(['config', 'modify', 'oidc-inst', '--clear-login'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.equal(
      (
        await invokeCli(['oidc-inst', 'login'], {
          configDir,
          env: baseEnv,
          credentialStore,
          vaultExecutor: recordingExecutor,
        })
      ).code,
      0,
    );
    assert.deepEqual(recordedLoginArgs.at(-1), ['login']);
  } finally {
    await fs.rm(tempDirCleanupPath(tempHome), { recursive: true, force: true });
  }
});

function tempDirCleanupPath(p: string): string {
  return p;
}
