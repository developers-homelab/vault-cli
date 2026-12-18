import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyConfig } from '../../src/config/schema.js';
import { InstanceResolutionError, resolveInstance } from '../../src/core/instance-resolver.js';

function makeConfig() {
  const config = createEmptyConfig();
  config.instances.staging = { url: 'https://staging.example.com' };
  config.instances.prod = { url: 'https://prod.example.com', namespace: 'admin' };
  config.currentInstance = 'staging';
  return config;
}

test('resolveInstance respects explicit > VAULT_CLI_INSTANCE > config.currentInstance', () => {
  const config = makeConfig();

  const explicit = resolveInstance(config, 'prod', { VAULT_CLI_INSTANCE: 'staging' });
  assert.equal(explicit.alias, 'prod');
  assert.equal(explicit.namespace, 'admin');
  assert.equal(explicit.source, 'explicit');

  const fromEnv = resolveInstance(config, undefined, { VAULT_CLI_INSTANCE: 'prod' });
  assert.equal(fromEnv.alias, 'prod');
  assert.equal(fromEnv.source, 'env');

  const fromConfig = resolveInstance(config, undefined, {});
  assert.equal(fromConfig.alias, 'staging');
  assert.equal(fromConfig.source, 'config');
});

test('resolveInstance fails closed when env alias is missing or no default exists (no localhost fallback)', () => {
  const config = makeConfig();

  assert.throws(
    () => resolveInstance(config, undefined, { VAULT_CLI_INSTANCE: 'nonexistent' }),
    (err: unknown) => err instanceof InstanceResolutionError && err.code === 'ENV_INSTANCE_NOT_FOUND',
  );

  delete config.currentInstance;
  assert.throws(
    () => resolveInstance(config, undefined, {}),
    (err: unknown) => err instanceof InstanceResolutionError && err.code === 'NO_DEFAULT_INSTANCE',
  );
});
