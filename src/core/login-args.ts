import type { InstanceLoginConfig } from '../config/schema.js';

const LOGIN_BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  'h',
  'help',
  'no-print',
  'no-store',
  'token-only',
  'non-interactive',
  'output-curl-string',
  'output-policy',
  'policy-override',
  'disable-redirects',
  'tls-skip-verify',
]);

const LOGIN_VALUE_FLAGS: ReadonlySet<string> = new Set([
  'method',
  'path',
  'format',
  'field',
  'mfa',
  'wrap-ttl',
  'unlock-key',
  'header',
  'tpm-device-path',
  'tpm-state-dir',
  'address',
  'agent-address',
  'namespace',
  'ns',
  'ca-cert',
  'ca-path',
  'client-cert',
  'client-key',
  'tls-server-name',
]);

function parseFlagToken(token: string): { name: string; hasEquals: boolean; value?: string } {
  const withoutDashes = token.startsWith('--') ? token.slice(2) : token.slice(1);
  const eqIdx = withoutDashes.indexOf('=');
  if (eqIdx >= 0) {
    return {
      name: withoutDashes.slice(0, eqIdx).toLowerCase(),
      hasEquals: true,
      value: withoutDashes.slice(eqIdx + 1),
    };
  }
  return {
    name: withoutDashes.toLowerCase(),
    hasEquals: false,
  };
}

/**
 * Merges non-secret per-instance `login` defaults into `vault login ...` invocations
 * while keeping Go `flag.FlagSet` ordering (flags strictly before key=value positionals)
 * and leaving explicit token/`-method` switches, `--help`, and `--` passthrough untouched.
 */
export function applyInstanceLoginDefaults(
  vaultArgs: readonly string[],
  loginConfig: InstanceLoginConfig | undefined,
  forcePassthrough: boolean,
): string[] {
  if (forcePassthrough || !loginConfig || vaultArgs[0] !== 'login') {
    return [...vaultArgs];
  }

  const rest = vaultArgs.slice(1);
  const userFlags: string[] = [];
  let userPositionals: string[] = [];
  let explicitMethod: string | undefined;
  let hasExplicitMethod = false;
  let hasExplicitPath = false;

  let i = 0;
  while (i < rest.length) {
    const tok = rest[i];
    if (tok === undefined) {
      break;
    }

    if (tok === '--' || tok === '-' || !tok.startsWith('-')) {
      userPositionals = rest.slice(i);
      break;
    }

    const parsed = parseFlagToken(tok);
    if (parsed.name === 'h' || parsed.name === 'help') {
      return [...vaultArgs];
    }

    if (parsed.name === 'method') {
      hasExplicitMethod = true;
      if (parsed.hasEquals) {
        explicitMethod = parsed.value ?? '';
        userFlags.push(tok);
        i += 1;
      } else {
        const nextVal = rest[i + 1];
        if (nextVal === undefined) {
          return [...vaultArgs];
        }
        explicitMethod = nextVal;
        userFlags.push(tok, nextVal);
        i += 2;
      }
      continue;
    }

    if (parsed.name === 'path') {
      hasExplicitPath = true;
      if (parsed.hasEquals) {
        userFlags.push(tok);
        i += 1;
      } else {
        const nextVal = rest[i + 1];
        if (nextVal === undefined) {
          return [...vaultArgs];
        }
        userFlags.push(tok, nextVal);
        i += 2;
      }
      continue;
    }

    if (parsed.hasEquals) {
      userFlags.push(tok);
      i += 1;
      continue;
    }

    if (LOGIN_BOOLEAN_FLAGS.has(parsed.name)) {
      userFlags.push(tok);
      i += 1;
      continue;
    }

    if (LOGIN_VALUE_FLAGS.has(parsed.name)) {
      const nextVal = rest[i + 1];
      if (nextVal !== undefined) {
        userFlags.push(tok, nextVal);
        i += 2;
      } else {
        userFlags.push(tok);
        i += 1;
      }
      continue;
    }

    // Unknown space-delimited flag: bail out safely rather than altering ambiguous argument order.
    return [...vaultArgs];
  }

  // If the user explicitly chose a different auth method (e.g., `-method=token`), do not inject defaults.
  if (hasExplicitMethod && explicitMethod !== loginConfig.method) {
    return [...vaultArgs];
  }

  // Direct token login (`vault-cli login -` or `vault-cli login <token>` without `key=value`) skips injection.
  for (const pos of userPositionals) {
    if (pos === '--') {
      continue;
    }
    if (pos === '-' || !pos.includes('=')) {
      return [...vaultArgs];
    }
  }

  const userParamKeys = new Set<string>();
  for (const pos of userPositionals) {
    if (pos === '--') {
      continue;
    }
    const eqIdx = pos.indexOf('=');
    if (eqIdx > 0) {
      userParamKeys.add(pos.slice(0, eqIdx));
    }
  }

  const injectedFlags: string[] = [];
  if (loginConfig.method && !hasExplicitMethod) {
    injectedFlags.push(`-method=${loginConfig.method}`);
  }
  if (loginConfig.path && !hasExplicitPath) {
    injectedFlags.push(`-path=${loginConfig.path}`);
  }

  const injectedPositionals: string[] = [];
  if (loginConfig.role && !userParamKeys.has('role')) {
    injectedPositionals.push(`role=${loginConfig.role}`);
  }
  if (loginConfig.params) {
    for (const key of Object.keys(loginConfig.params).sort()) {
      if (!userParamKeys.has(key)) {
        injectedPositionals.push(`${key}=${loginConfig.params[key]!}`);
      }
    }
  }

  return ['login', ...injectedFlags, ...userFlags, ...injectedPositionals, ...userPositionals];
}
