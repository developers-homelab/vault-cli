import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeCredentialScope } from '../../src/auth/credential-key.js';
import { buildSanitizedEnv } from '../../src/core/execution-context.js';
import type { ResolvedInstance } from '../../src/core/instance-resolver.js';

test('buildSanitizedEnv isolates Vault env vars, strips VAULT_TOKEN with warning, and rejects unknown overrides', () => {
  const instance: ResolvedInstance = {
    alias: 'staging',
    url: 'https://vault.staging.example.com',
    credentialScope: computeCredentialScope('https://vault.staging.example.com'),
    source: 'explicit',
  };

  const baseEnv: NodeJS.ProcessEnv = {
    PATH: '/usr/bin',
    TERM: 'xterm-256color',
    HOME: '/home/tester',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
    VAULT_FORMAT: 'json',
    VAULT_TOKEN: 'hvs.secret-external-token-must-never-leak',
    VAULT_ADDR: 'https://hijack.example.com',
    VAULT_NAMESPACE: 'hijack-ns',
    VAULT_AGENT_ADDR: 'https://agent.hijack.example.com',
    VAULT_PROXY_ADDR: 'http://proxy.hijack.example.com',
    VAULT_HTTP_PROXY: 'http://proxy.hijack.example.com',
    VAULT_SKIP_VERIFY: 'true',
    VAULT_CACERT: '/tmp/untrusted.pem',
    VAULT_CACERT_BYTES: '---CERT---',
    VAULT_CAPATH: '/tmp/certs',
    VAULT_CLIENT_CERT: '/tmp/client.pem',
    VAULT_CLIENT_KEY: '/tmp/client.key',
    VAULT_TLS_SERVER_NAME: 'hijack.internal',
    VAULT_DISABLE_REDIRECTS: 'true',
    VAULT_SRV_LOOKUP: 'true',
    VAULT_REDIRECT_ADDR: 'https://redirect.hijack.example.com',
    VAULT_FUTURE_UNKNOWN_FLAG: 'danger',
    HTTP_PROXY: 'http://proxy.example.com:8080',
    HTTPS_PROXY: 'https://proxy.example.com:8443',
    ALL_PROXY: 'socks5://proxy.example.com:1080',
    SSL_CERT_FILE: '/tmp/rogue.pem',
    NODE_EXTRA_CA_CERTS: '/tmp/node-ca.pem',
    UNRELATED_SECRET: 'should-not-pass',
  };

  const { env, warnings } = buildSanitizedEnv({
    baseEnv,
    resolvedInstance: instance,
    vaultHclPath: '/home/tester/.vault-cli/vault.hcl',
    platform: 'linux',
  });

  assert.deepEqual(warnings, ['VAULT_TOKEN_IGNORED']);

  assert.equal(env.VAULT_ADDR, 'https://vault.staging.example.com');
  assert.equal(env.VAULT_CONFIG_PATH, '/home/tester/.vault-cli/vault.hcl');
  assert.equal(env.VAULT_CLI_CREDENTIAL_SCOPE, instance.credentialScope);
  assert.equal('VAULT_NAMESPACE' in env, false);
  assert.equal('VAULT_TOKEN' in env, false);
  assert.equal(env.VAULT_FORMAT, 'json');
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/1000/bus');

  for (const strippedKey of [
    'VAULT_AGENT_ADDR',
    'VAULT_PROXY_ADDR',
    'VAULT_HTTP_PROXY',
    'VAULT_SKIP_VERIFY',
    'VAULT_CACERT',
    'VAULT_CACERT_BYTES',
    'VAULT_CAPATH',
    'VAULT_CLIENT_CERT',
    'VAULT_CLIENT_KEY',
    'VAULT_TLS_SERVER_NAME',
    'VAULT_DISABLE_REDIRECTS',
    'VAULT_SRV_LOOKUP',
    'VAULT_REDIRECT_ADDR',
    'VAULT_FUTURE_UNKNOWN_FLAG',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'ALL_PROXY',
    'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS',
    'UNRELATED_SECRET',
  ]) {
    assert.equal(strippedKey in env, false, `Expected ${strippedKey} to be stripped`);
  }
});

test('buildSanitizedEnv sets VAULT_NAMESPACE when instance specifies non-root namespace', () => {
  const instance: ResolvedInstance = {
    alias: 'prod',
    url: 'https://vault.prod.example.com',
    namespace: 'team-a/sub',
    credentialScope: computeCredentialScope('https://vault.prod.example.com', 'team-a/sub'),
    source: 'config',
  };

  const { env, warnings } = buildSanitizedEnv({
    baseEnv: { PATH: 'C:\\Windows' },
    resolvedInstance: instance,
    vaultHclPath: 'C:\\Users\\test\\.vault-cli\\vault.hcl',
    platform: 'win32',
  });

  assert.deepEqual(warnings, []);
  assert.equal(env.VAULT_NAMESPACE, 'team-a/sub');
  assert.equal(env.VAULT_ADDR, 'https://vault.prod.example.com');
});
