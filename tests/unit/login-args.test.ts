import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InstanceLoginConfig } from '../../src/config/schema.js';
import { applyInstanceLoginDefaults } from '../../src/core/login-args.js';

const OIDC_CONFIG: InstanceLoginConfig = {
  method: 'oidc',
  path: 'oidc-corp',
  role: 'authentik',
  params: { port: '8250', listenaddress: 'localhost' },
};

test('applyInstanceLoginDefaults injects configured flags before positionals and merges defaults', () => {
  assert.deepEqual(applyInstanceLoginDefaults(['login'], OIDC_CONFIG, false), [
    'login',
    '-method=oidc',
    '-path=oidc-corp',
    'role=authentik',
    'listenaddress=localhost',
    'port=8250',
  ]);

  // User flags stay in Go flags region BEFORE key=value positionals.
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-no-print', '-format=json'], OIDC_CONFIG, false),
    [
      'login',
      '-method=oidc',
      '-path=oidc-corp',
      '-no-print',
      '-format=json',
      'role=authentik',
      'listenaddress=localhost',
      'port=8250',
    ],
  );

  // User role overrides default role while preserving configured method, path, and extra params.
  assert.deepEqual(applyInstanceLoginDefaults(['login', 'role=ops'], OIDC_CONFIG, false), [
    'login',
    '-method=oidc',
    '-path=oidc-corp',
    'listenaddress=localhost',
    'port=8250',
    'role=ops',
  ]);

  // Passing the same -method or -path keeps defaults without duplication.
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-method', 'oidc', '-no-store'], OIDC_CONFIG, false),
    [
      'login',
      '-path=oidc-corp',
      '-method',
      'oidc',
      '-no-store',
      'role=authentik',
      'listenaddress=localhost',
      'port=8250',
    ],
  );
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-path=custom-oidc'], OIDC_CONFIG, false),
    [
      'login',
      '-method=oidc',
      '-path=custom-oidc',
      'role=authentik',
      'listenaddress=localhost',
      'port=8250',
    ],
  );
});

test('applyInstanceLoginDefaults skips injection on method switch, token login, help, non-login, and "--" passthrough', () => {
  // Different method switches away cleanly.
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-method=token'], OIDC_CONFIG, false),
    ['login', '-method=token'],
  );
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-method', 'userpass', 'username=alice'], OIDC_CONFIG, false),
    ['login', '-method', 'userpass', 'username=alice'],
  );

  // Direct stdin or bare token login skips OIDC defaults.
  assert.deepEqual(applyInstanceLoginDefaults(['login', '-'], OIDC_CONFIG, false), ['login', '-']);
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-no-print', '-'], OIDC_CONFIG, false),
    ['login', '-no-print', '-'],
  );
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', 'hvs.exampletoken'], OIDC_CONFIG, false),
    ['login', 'hvs.exampletoken'],
  );

  // Help flags and force-passthrough "--" remain pure passthrough.
  assert.deepEqual(applyInstanceLoginDefaults(['login', '--help'], OIDC_CONFIG, false), [
    'login',
    '--help',
  ]);
  assert.deepEqual(applyInstanceLoginDefaults(['login'], OIDC_CONFIG, true), ['login']);

  // Non-login commands are untouched.
  assert.deepEqual(applyInstanceLoginDefaults(['status'], OIDC_CONFIG, false), ['status']);

  // Unknown space-delimited flags bail out safely.
  assert.deepEqual(
    applyInstanceLoginDefaults(['login', '-future-flag', 'val'], OIDC_CONFIG, false),
    ['login', '-future-flag', 'val'],
  );
});
