import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeCredentialScope,
  isValidCredentialScope,
} from '../../src/auth/credential-key.js';
import { normalizeVaultNamespace, normalizeVaultUrl } from '../../src/config/schema.js';

test('computeCredentialScope isolates different URLs and namespaces and shares identical canonical scope', () => {
  const urlA1 = normalizeVaultUrl('HTTPS://Vault.Example.COM:443/');
  const urlA2 = normalizeVaultUrl('https://vault.example.com');
  const urlB = normalizeVaultUrl('https://vault.example.com/proxy');

  const nsRoot1 = normalizeVaultNamespace(undefined);
  const nsRoot2 = normalizeVaultNamespace('/root/');
  const nsAdmin = normalizeVaultNamespace('/admin/');
  const nsAdminUpper = normalizeVaultNamespace('Admin');

  const keyA1 = computeCredentialScope(urlA1, nsRoot1);
  const keyA2 = computeCredentialScope(urlA2, nsRoot2);
  const keyB = computeCredentialScope(urlB, nsRoot1);
  const keyAAdmin = computeCredentialScope(urlA1, nsAdmin);
  const keyAAdminUpper = computeCredentialScope(urlA1, nsAdminUpper);

  assert.equal(isValidCredentialScope(keyA1), true);
  assert.equal(keyA1, keyA2);
  assert.notEqual(keyA1, keyB);
  assert.notEqual(keyA1, keyAAdmin);
  assert.notEqual(keyAAdmin, keyAAdminUpper);

  assert.equal(isValidCredentialScope(undefined), false);
  assert.equal(isValidCredentialScope('abc'), false);
  assert.equal(isValidCredentialScope('G'.repeat(64)), false);
});
