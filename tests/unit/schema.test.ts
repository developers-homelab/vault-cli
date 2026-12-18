import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ConfigError,
  createEmptyConfig,
  formatLoginSummary,
  normalizeLoginConfig,
  normalizeVaultNamespace,
  normalizeVaultUrl,
  parseAuthParam,
  parseConfig,
  serializeConfig,
  validateAlias,
} from '../../src/config/schema.js';
import { BASELINE_VAULT_COMMANDS } from '../../src/core/vault-commands.js';

test('validateAlias accepts valid aliases and is case-sensitive', () => {
  assert.doesNotThrow(() => validateAlias('mjm-staging', BASELINE_VAULT_COMMANDS));
  assert.doesNotThrow(() => validateAlias('Prod_01', BASELINE_VAULT_COMMANDS));
  assert.doesNotThrow(() => validateAlias('A', BASELINE_VAULT_COMMANDS));
});

test('validateAlias rejects invalid syntax, prototype keys, wrapper & Vault commands', () => {
  for (const invalid of ['', '-bad', '_bad', 'bad alias', 'bad.alias', 'a'.repeat(65)]) {
    assert.throws(() => validateAlias(invalid, BASELINE_VAULT_COMMANDS), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'INVALID_ALIAS';
    });
  }

  for (const protoKey of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
    assert.throws(() => validateAlias(protoKey, BASELINE_VAULT_COMMANDS), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'INVALID_ALIAS';
    });
  }

  for (const wrapperCmd of ['config', 'setup', 'version', 'help']) {
    assert.throws(() => validateAlias(wrapperCmd, BASELINE_VAULT_COMMANDS), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'ALIAS_RESERVED';
    });
  }

  for (const vaultCmd of ['status', 'login', 'kv', 'secrets', 'operator', 'read']) {
    assert.throws(() => validateAlias(vaultCmd, BASELINE_VAULT_COMMANDS), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'ALIAS_VAULT_CONFLICT';
    });
  }
});

test('normalizeVaultUrl enforces HTTPS, preserves reverse-proxy path, and canonicalizes host/port/slash', () => {
  assert.equal(
    normalizeVaultUrl('HTTPS://Vault.Example.COM:443/'),
    'https://vault.example.com',
  );
  assert.equal(
    normalizeVaultUrl('https://Vault.Example.COM/vault-proxy/'),
    'https://vault.example.com/vault-proxy',
  );
  assert.equal(
    normalizeVaultUrl('https://vault.example.com:8200/BasePath/'),
    'https://vault.example.com:8200/BasePath',
  );

  assert.throws(() => normalizeVaultUrl('http://127.0.0.1:8200'), (err: unknown) => {
    return err instanceof ConfigError && err.code === 'HTTP_NOT_ALLOWED';
  });
  for (const badUrl of [
    'ftp://vault.example.com',
    'https://user:pass@vault.example.com',
    'https://vault.example.com?foo=bar',
    'https://vault.example.com#frag',
    'https://vault.example.com/a/../b',
    'not-a-url',
  ]) {
    assert.throws(() => normalizeVaultUrl(badUrl), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'INVALID_URL';
    });
  }
});

test('normalizeVaultNamespace trims outer slashes, collapses root/empty, preserves case, rejects invalid', () => {
  assert.equal(normalizeVaultNamespace(undefined), undefined);
  assert.equal(normalizeVaultNamespace(''), undefined);
  assert.equal(normalizeVaultNamespace('/'), undefined);
  assert.equal(normalizeVaultNamespace('root'), undefined);
  assert.equal(normalizeVaultNamespace('/root/'), undefined);
  assert.equal(normalizeVaultNamespace('/team-a/sub/'), 'team-a/sub');
  assert.equal(normalizeVaultNamespace('Team-A'), 'Team-A');
  assert.equal(normalizeVaultNamespace('Root'), 'Root');

  for (const bad of ['team a', 'team//sub', 'team/../other', 'team?a=1', 'team\\sub', 'team\nb']) {
    assert.throws(() => normalizeVaultNamespace(bad), (err: unknown) => {
      return err instanceof ConfigError && err.code === 'INVALID_NAMESPACE';
    });
  }
});

test('parseConfig rejects corrupted JSON, future schema versions, secret fields, and dangling currentInstance', () => {
  assert.throws(() => parseConfig('{invalid-json'), (err: unknown) => {
    return err instanceof ConfigError && err.code === 'CONFIG_CORRUPTED';
  });

  assert.throws(() => parseConfig(JSON.stringify({ version: 2, instances: {} })), (err: unknown) => {
    return err instanceof ConfigError && err.code === 'CONFIG_UNSUPPORTED_VERSION';
  });

  assert.throws(
    () =>
      parseConfig(
        JSON.stringify({
          version: 1,
          instances: {
            staging: { url: 'https://vault.example.com', token: 'hvs.secret' },
          },
        }),
      ),
    (err: unknown) => err instanceof ConfigError && err.code === 'CONFIG_INVALID',
  );

  assert.throws(
    () =>
      parseConfig(
        JSON.stringify({
          version: 1,
          currentInstance: 'missing',
          instances: {},
        }),
      ),
    (err: unknown) => err instanceof ConfigError && err.code === 'CONFIG_INVALID',
  );

  const empty = createEmptyConfig();
  assert.equal(Object.getPrototypeOf(empty.instances), null);
  empty.instances.staging = {
    url: 'https://vault.example.com',
    namespace: 'admin',
    login: {
      method: 'oidc',
      path: 'oidc-corp',
      role: 'authentik',
      params: { port: '8250' },
    },
  };
  empty.currentInstance = 'staging';
  const roundTrip = parseConfig(serializeConfig(empty));
  assert.equal(roundTrip.currentInstance, 'staging');
  assert.equal(roundTrip.instances.staging?.namespace, 'admin');
  assert.equal(roundTrip.instances.staging?.login?.method, 'oidc');
  assert.equal(roundTrip.instances.staging?.login?.path, 'oidc-corp');
  assert.equal(roundTrip.instances.staging?.login?.role, 'authentik');
  assert.equal(roundTrip.instances.staging?.login?.params?.port, '8250');
});

test('login config normalization enforces secret safety and validates parameters', () => {
  const normalized = normalizeLoginConfig({
    method: 'oidc',
    path: '/oidc-corp/',
    role: 'authentik',
    params: { listenaddress: 'localhost', port: '8250' },
  });
  assert.deepEqual(normalized, {
    method: 'oidc',
    path: 'oidc-corp',
    role: 'authentik',
    params: Object.assign(Object.create(null), { listenaddress: 'localhost', port: '8250' }),
  });
  assert.equal(
    formatLoginSummary(normalized),
    'oidc (path=oidc-corp, role=authentik, listenaddress=localhost, port=8250)',
  );
  assert.equal(formatLoginSummary(undefined), '-');

  assert.deepEqual(parseAuthParam('port=8250'), ['port', '8250']);

  // Reject secret parameter keys and token/JWT literals.
  for (const secretParam of [
    'password=hunter2',
    'secret_id=abc',
    'client_secret=xyz',
    'token=abc',
    'vault_token=hvs.abc123456',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
    'username=hvs.1234567890abcdef',
    'assertion=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
  ]) {
    assert.throws(
      () => parseAuthParam(secretParam),
      (err: unknown) => err instanceof ConfigError && err.code === 'FORBIDDEN_LOGIN_SECRET',
      `Expected secret rejection for ${secretParam}`,
    );
  }

  // Reject invalid syntax or flag injection inside login fields.
  for (const bad of [
    { method: '-oidc' },
    { method: 'oidc space' },
    { path: '../etc' },
    { path: '-bad' },
    { role: '-address=evil' },
    { role: 'hvs.1234567890abcdef' },
  ]) {
    assert.throws(() => normalizeLoginConfig(bad), ConfigError);
  }

  // Config JSON with embedded secret login parameter is also rejected on load.
  assert.throws(
    () =>
      parseConfig(
        JSON.stringify({
          version: 1,
          instances: {
            staging: {
              url: 'https://vault.example.com',
              login: {
                method: 'approle',
                params: { role_id: 'abc', secret_id: 'super-secret' },
              },
            },
          },
        }),
      ),
    (err: unknown) => err instanceof ConfigError && err.code === 'FORBIDDEN_LOGIN_SECRET',
  );
});
