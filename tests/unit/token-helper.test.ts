import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeCredentialScope } from '../../src/auth/credential-key.js';
import {
  CredentialStoreError,
  KeyringCredentialStore,
  resolveLinuxKeyringStore,
  type CredentialStore,
  type KeyringAdapter,
} from '../../src/auth/credential-store.js';
import { runTokenHelper } from '../../src/auth/token-helper.js';

function createMemoryAdapter(): { adapter: KeyringAdapter; map: Map<string, string> } {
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
  return { adapter, map };
}

test('runTokenHelper implements get/store/erase protocol and rejects missing/invalid scope', async () => {
  const { adapter } = createMemoryAdapter();
  const store: CredentialStore = new KeyringCredentialStore({ adapter });
  const scopeA = computeCredentialScope('https://vault-a.example.com');
  const scopeB = computeCredentialScope('https://vault-b.example.com');

  const execHelper = async (
    action: string | undefined,
    scope: string | undefined,
    stdinValue = '',
  ) => {
    let stdout = '';
    let stderr = '';
    const code = await runTokenHelper({
      action,
      env: scope === undefined ? {} : { VAULT_CLI_CREDENTIAL_SCOPE: scope },
      readStdin: async () => stdinValue,
      writeStdout: (c) => {
        stdout += c;
      },
      writeStderr: (c) => {
        stderr += c;
      },
      store,
    });
    return { code, stdout, stderr };
  };

  // Reject missing or malformed scope.
  const noScope = await execHelper('get', undefined);
  assert.equal(noScope.code, 1);
  assert.equal(noScope.stdout, '');
  assert.match(noScope.stderr, /VAULT_CLI_CREDENTIAL_SCOPE/);

  const badScope = await execHelper('get', 'not-a-sha256');
  assert.equal(badScope.code, 1);

  // Empty store returns exit 0 with empty stdout.
  assert.deepEqual(await execHelper('get', scopeA), { code: 0, stdout: '', stderr: '' });

  // Store token for A and B separately.
  assert.equal((await execHelper('store', scopeA, 'hvs.token-a\r\n')).code, 0);
  assert.equal((await execHelper('store', scopeB, 'hvs.token-b\n')).code, 0);

  assert.equal((await execHelper('get', scopeA)).stdout, 'hvs.token-a');
  assert.equal((await execHelper('get', scopeB)).stdout, 'hvs.token-b');

  // Empty stdin is rejected without leaking token content.
  const emptyStore = await execHelper('store', scopeA, '\n');
  assert.equal(emptyStore.code, 1);

  // Erase A leaves B intact; erasing nonexistent key succeeds idempotently.
  assert.equal((await execHelper('erase', scopeA)).code, 0);
  assert.equal((await execHelper('get', scopeA)).stdout, '');
  assert.equal((await execHelper('get', scopeB)).stdout, 'hvs.token-b');
  assert.equal((await execHelper('erase', scopeA)).code, 0);
});

test('runTokenHelper sanitizes backend failures without leaking secrets', async () => {
  const secretToken = 'hvs.super-secret-value-12345';
  const failingStore: CredentialStore = {
    async get() {
      throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Keyring is locked');
    },
    async store() {
      throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Keyring is locked');
    },
    async erase() {
      throw new CredentialStoreError('BACKEND_UNAVAILABLE', 'Keyring is locked');
    },
  };

  let stderr = '';
  const code = await runTokenHelper({
    action: 'store',
    env: { VAULT_CLI_CREDENTIAL_SCOPE: computeCredentialScope('https://vault.example.com') },
    readStdin: async () => secretToken,
    writeStdout: () => undefined,
    writeStderr: (c) => {
      stderr += c;
    },
    store: failingStore,
  });

  assert.equal(code, 1);
  assert.equal(stderr.includes(secretToken), false);
  assert.match(stderr, /Keyring is locked/);
});

test('KeyringCredentialStore chunks oversized tokens and cleans stale chunks on shrink or erase', async () => {
  const { adapter, map } = createMemoryAdapter();
  const store = new KeyringCredentialStore({ adapter, chunkThresholdBytes: 10 });
  const key = computeCredentialScope('https://vault.example.com');

  const longToken = 'hvb.' + 'X'.repeat(35);
  await store.store(key, longToken);
  assert.equal(await store.get(key), longToken);
  assert.ok(map.size > 2);

  // Shrink to a small non-chunked token and verify trailing chunks are removed.
  await store.store(key, 'hvs.short');
  assert.equal(await store.get(key), 'hvs.short');
  assert.equal(map.size, 1);

  // Store oversized again then erase completely.
  await store.store(key, longToken);
  await store.erase(key);
  assert.equal(await store.get(key), null);
  assert.equal(map.size, 0);
});

test('resolveLinuxKeyringStore enforces secret-service by default and allows explicit keyutils opt-in', () => {
  assert.equal(resolveLinuxKeyringStore({}), 'secret-service');
  assert.equal(
    resolveLinuxKeyringStore({ VAULT_CLI_LINUX_KEYRING: 'secret-service' }),
    'secret-service',
  );
  assert.equal(resolveLinuxKeyringStore({ VAULT_CLI_LINUX_KEYRING: 'keyutils' }), 'keyutils');
  assert.throws(
    () => resolveLinuxKeyringStore({ VAULT_CLI_LINUX_KEYRING: 'plaintext' }),
    (err: unknown) => err instanceof CredentialStoreError && err.code === 'BACKEND_UNAVAILABLE',
  );
});
