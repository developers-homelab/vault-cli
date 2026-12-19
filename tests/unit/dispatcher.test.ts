import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyConfig } from '../../src/config/schema.js';
import { DispatchError, dispatchArgv } from '../../src/core/dispatcher.js';
import { BASELINE_VAULT_COMMANDS } from '../../src/core/vault-commands.js';

function makeConfig() {
  const config = createEmptyConfig();
  config.instances['mjm-staging'] = { url: 'https://staging.example.com' };
  config.instances['mjm-production'] = { url: 'https://prod.example.com' };
  config.currentInstance = 'mjm-staging';
  return config;
}

test('dispatchArgv routes all cases in design.md Section 3.5 table', () => {
  const config = makeConfig();

  assert.deepEqual(dispatchArgv(['config', 'ls'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'config',
    args: ['ls'],
  });
  assert.deepEqual(
    dispatchArgv(['config', 'use', 'mjm-staging'], config, BASELINE_VAULT_COMMANDS),
    { kind: 'config', args: ['use', 'mjm-staging'] },
  );
  assert.deepEqual(dispatchArgv(['setup', '--force'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'setup',
    args: ['--force'],
  });
  assert.deepEqual(dispatchArgv(['status'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'vault',
    forcePassthrough: false,
    vaultArgs: ['status'],
  });
  assert.deepEqual(
    dispatchArgv(['mjm-production', 'status'], config, BASELINE_VAULT_COMMANDS),
    {
      kind: 'vault',
      forcePassthrough: false,
      explicitAlias: 'mjm-production',
      vaultArgs: ['status'],
    },
  );
  assert.deepEqual(
    dispatchArgv(['mjm-staging', '--help'], config, BASELINE_VAULT_COMMANDS),
    {
      kind: 'vault',
      forcePassthrough: false,
      explicitAlias: 'mjm-staging',
      vaultArgs: ['--help'],
    },
  );
  assert.deepEqual(dispatchArgv(['--help'], config, BASELINE_VAULT_COMMANDS), { kind: 'help' });
  assert.deepEqual(dispatchArgv(['version'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'version',
  });
  assert.deepEqual(dispatchArgv(['--version'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'version',
  });
  assert.deepEqual(
    dispatchArgv(['mjm-staging', 'version'], config, BASELINE_VAULT_COMMANDS),
    {
      kind: 'vault',
      forcePassthrough: false,
      explicitAlias: 'mjm-staging',
      vaultArgs: ['version'],
    },
  );
  assert.deepEqual(dispatchArgv(['--', 'version'], config, BASELINE_VAULT_COMMANDS), {
    kind: 'vault',
    forcePassthrough: true,
    vaultArgs: ['version'],
  });
  assert.throws(
    () => dispatchArgv(['unknown-host', 'status'], config, BASELINE_VAULT_COMMANDS),
    (err: unknown) => err instanceof DispatchError && err.code === 'UNKNOWN_COMMAND_OR_INSTANCE',
  );
});

test('dispatchArgv parses prefix --lang without intercepting Vault command --lang flags', () => {
  const config = makeConfig();

  const prefixRoute = dispatchArgv(
    ['--lang', 'zh-TW', 'mjm-staging', 'status'],
    config,
    BASELINE_VAULT_COMMANDS,
  );
  assert.deepEqual(prefixRoute, {
    kind: 'vault',
    cliLang: 'zh-TW',
    forcePassthrough: false,
    explicitAlias: 'mjm-staging',
    vaultArgs: ['status'],
  });

  const equalsRoute = dispatchArgv(
    ['--lang=ja', 'config', 'ls'],
    config,
    BASELINE_VAULT_COMMANDS,
  );
  assert.deepEqual(equalsRoute, {
    kind: 'config',
    cliLang: 'ja',
    args: ['ls'],
  });

  // "--lang" appearing after the Vault command belongs to Vault, not wrapper.
  const vaultLangRoute = dispatchArgv(
    ['mjm-staging', 'kv', 'put', 'secret/foo', '--lang=raw'],
    config,
    BASELINE_VAULT_COMMANDS,
  );
  assert.deepEqual(vaultLangRoute, {
    kind: 'vault',
    forcePassthrough: false,
    explicitAlias: 'mjm-staging',
    vaultArgs: ['kv', 'put', 'secret/foo', '--lang=raw'],
  });
});

test('dispatchArgv enforces conflict detection, missing command guards, and unknown prefix flags', () => {
  const config = makeConfig();

  assert.throws(
    () => dispatchArgv(['mjm-staging'], config, BASELINE_VAULT_COMMANDS),
    (err: unknown) =>
      err instanceof DispatchError && err.code === 'MISSING_VAULT_COMMAND_FOR_INSTANCE',
  );

  assert.throws(
    () => dispatchArgv(['--'], config, BASELINE_VAULT_COMMANDS),
    (err: unknown) =>
      err instanceof DispatchError && err.code === 'MISSING_VAULT_COMMAND_AFTER_DASH_DASH',
  );

  assert.throws(
    () => dispatchArgv(['--bogus', 'status'], config, BASELINE_VAULT_COMMANDS),
    (err: unknown) => err instanceof DispatchError && err.code === 'UNKNOWN_PREFIX_OPTION',
  );

  // Simulated Vault upgrade introducing a new command colliding with an existing alias.
  const upgradedCommands = new Set([...BASELINE_VAULT_COMMANDS, 'mjm-staging']);
  assert.throws(
    () => dispatchArgv(['mjm-staging', 'status'], config, upgradedCommands),
    (err: unknown) => err instanceof DispatchError && err.code === 'ALIAS_VAULT_CONFLICT',
  );
  // Explicit "--" forces official Vault command passthrough cleanly.
  assert.deepEqual(dispatchArgv(['--', 'mjm-staging', 'status'], config, upgradedCommands), {
    kind: 'vault',
    forcePassthrough: true,
    vaultArgs: ['mjm-staging', 'status'],
  });
});
