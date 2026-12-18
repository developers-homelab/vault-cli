import * as crypto from 'node:crypto';

export const CREDENTIAL_SERVICE = 'developers-homelab.vault-cli' as const;

const CREDENTIAL_SCOPE_PATTERN = /^[0-9a-f]{64}$/;

export function computeCredentialScope(
  canonicalUrl: string,
  canonicalNamespace?: string,
): string {
  const payload = JSON.stringify([canonicalUrl, canonicalNamespace ?? '']);
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function isValidCredentialScope(scope: string | undefined): scope is string {
  return typeof scope === 'string' && CREDENTIAL_SCOPE_PATTERN.test(scope);
}
