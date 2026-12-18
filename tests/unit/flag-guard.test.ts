import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlagGuardError, validateVaultArgs } from '../../src/core/flag-guard.js';

test('validateVaultArgs rejects all forbidden cross-scope, TLS, redirect, and header flags', () => {
  const blockedInvocations: string[][] = [
    ['status', '-address=https://other.example.com'],
    ['status', '--address', 'https://other.example.com'],
    ['status', '-ADDRESS=https://other.example.com'],
    ['-address=https://other.example.com', 'status'],
    ['secrets', 'list', '-namespace=other'],
    ['secrets', 'list', '-ns', 'other'],
    ['secrets', 'list', '--ns=other'],
    ['status', '-agent-address=https://agent.example.com'],
    ['status', '-ca-cert=/tmp/ca.pem'],
    ['status', '-ca-path=/tmp/certs'],
    ['status', '-client-cert=/tmp/cert.pem', '-client-key=/tmp/key.pem'],
    ['status', '-tls-server-name=other.internal'],
    ['status', '-tls-skip-verify'],
    ['status', '-disable-redirects'],
    ['read', '-header=X-Vault-Token: hvs.evil', 'secret/app'],
    ['read', '-header', 'X-Vault-Namespace=admin', 'secret/app'],
    ['read', '--header', 'Host: spoof.example.com', 'secret/app'],
    ['read', '-header=Proxy-Authorization: Basic abc', 'secret/app'],
    // Value flag before forbidden flag must NOT skip the forbidden flag check!
    ['kv', 'get', '-mount', 'secret', '-address=https://evil.example.com', 'myapp'],
    ['read', '-format', 'json', '-namespace', 'other', 'secret/myapp'],
    ['token', 'create', '-explicit-max-ttl', '1h', '-address=https://evil.example.com'],
    ['kv', 'get', '-version', '2', '-address=https://evil.example.com', 'secret/app'],
    ['token', 'lookup', '-accessor', '-address=https://evil.example.com', 'acc-123'],
  ];

  for (const args of blockedInvocations) {
    assert.throws(
      () => validateVaultArgs(args),
      (err: unknown) =>
        err instanceof FlagGuardError &&
        (err.code === 'FORBIDDEN_FLAG' || err.code === 'FORBIDDEN_HEADER'),
      `Expected rejection for: ${args.join(' ')}`,
    );
  }
});

test('validateVaultArgs fails closed on ambiguous unknown space-delimited flags before sensitive tokens', () => {
  assert.throws(
    () => validateVaultArgs(['read', '-future-flag', 'val', '-address=https://evil.example.com', 'secret/a']),
    (err: unknown) => err instanceof FlagGuardError && err.code === 'AMBIGUOUS_FLAG',
  );
  assert.throws(
    () => validateVaultArgs(['kv', 'get', '-format', '-address=https://evil.example.com', 'secret/app']),
    (err: unknown) => err instanceof FlagGuardError && err.code === 'AMBIGUOUS_FLAG',
  );
});

test('validateVaultArgs blocks local daemon/agent/proxy/migration commands', () => {
  for (const cmdArgs of [
    ['server', '-dev'],
    ['agent', '-config=agent.hcl'],
    ['proxy', '-config=proxy.hcl'],
    ['operator', 'migrate', '-config=migrate.hcl'],
    ['operator', 'diagnose', '-config=vault.hcl'],
  ]) {
    assert.throws(
      () => validateVaultArgs(cmdArgs),
      (err: unknown) => err instanceof FlagGuardError && err.code === 'BLOCKED_VAULT_COMMAND',
    );
  }
});

test('validateVaultArgs permits safe Vault flags, headers, KV secret payloads, and post-"--" literals', () => {
  const safeInvocations: string[][] = [
    ['status'],
    ['login', '-method=oidc', 'role=authentik'],
    ['kv', 'get', '-mount=secret', '-format=json', 'myapp'],
    ['kv', 'get', '-version', '2', 'secret/app'],
    ['token', 'create', '-explicit-max-ttl', '1h'],
    ['kv', 'put', '-mount', 'secret', 'myapp', 'note=-address=https://not-a-flag.example.com'],
    ['kv', 'put', 'secret/myapp', 'title=hello world', 'json={"a":1}'],
    ['read', '-header=X-Custom-Trace=123', 'secret/myapp'],
    ['kv', 'put', '--', '-literal-key', '-address=https://literal.example.com'],
    ['operator', 'raft', 'list-peers'],
  ];

  for (const args of safeInvocations) {
    assert.doesNotThrow(
      () => validateVaultArgs(args),
      `Expected safe args to pass: ${args.join(' ')}`,
    );
  }
});
