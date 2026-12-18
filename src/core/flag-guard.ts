import {
  BLOCKED_SUBCOMMAND_PAIRS,
  BLOCKED_TOP_LEVEL_COMMANDS,
  VAULT_PARENT_COMMANDS,
} from './vault-commands.js';

export type FlagGuardErrorCode =
  | 'BLOCKED_VAULT_COMMAND'
  | 'FORBIDDEN_FLAG'
  | 'FORBIDDEN_HEADER'
  | 'AMBIGUOUS_FLAG';

export class FlagGuardError extends Error {
  readonly code: FlagGuardErrorCode;
  readonly details: Record<string, string>;

  constructor(code: FlagGuardErrorCode, message: string, details: Record<string, string> = {}) {
    super(message);
    this.name = 'FlagGuardError';
    this.code = code;
    this.details = details;
  }
}

export const FORBIDDEN_VAULT_FLAGS: ReadonlySet<string> = new Set([
  'address',
  'agent-address',
  'namespace',
  'ns',
  'ca-cert',
  'ca-path',
  'client-cert',
  'client-key',
  'tls-server-name',
  'tls-skip-verify',
  'disable-redirects',
]);

const KNOWN_BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  'h',
  'help',
  'v',
  'non-interactive',
  'output-curl-string',
  'output-policy',
  'policy-override',
  'no-print',
  'no-store',
  'token-only',
  'detailed',
  'force',
  'f',
  'self',
  'orphan',
  'accessor',
  'no-default-policy',
  'renewable',
  'local',
  'seal-wrap',
  'tls-skip-verify',
  'disable-redirects',
  'dr-token',
  'recovery-token',
]);

const KNOWN_VALUE_FLAGS: ReadonlySet<string> = new Set([
  'address',
  'agent-address',
  'namespace',
  'ns',
  'ca-cert',
  'ca-path',
  'client-cert',
  'client-key',
  'tls-server-name',
  'header',
  'mfa',
  'tpm-device-path',
  'tpm-state-dir',
  'unlock-key',
  'wrap-ttl',
  'field',
  'format',
  'snapshot-id',
  'method',
  'path',
  'mount',
  'cas',
  'version',
  'versions',
  'ttl',
  'period',
  'explicit-max-ttl',
  'policy',
  'role',
  'metadata',
  'type',
  'description',
  'id',
  'display-name',
  'entity-alias',
  'num-uses',
  'use-limit',
  'increment',
  'max-versions',
  'delete-version-after',
  'creation-ttl',
  'allowed-response-headers',
  'audit-non-hmac-request-keys',
  'audit-non-hmac-response-keys',
  'listing-visibility',
  'passthrough-request-headers',
  'plugin-version',
  'options',
  'config',
]);

const SUBCOMMAND_CHAIN_CHILDREN: Readonly<Record<string, ReadonlySet<string>>> = {
  kv: new Set(['metadata']),
  operator: new Set(['raft', 'usage']),
  secrets: new Set([]),
};

function stripLeadingDashes(flagToken: string): string {
  if (flagToken.startsWith('--')) {
    return flagToken.slice(2);
  }
  if (flagToken.startsWith('-')) {
    return flagToken.slice(1);
  }
  return flagToken;
}

function parseFlagToken(token: string): { name: string; hasEquals: boolean; value?: string } {
  const withoutDashes = stripLeadingDashes(token);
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

function checkForbiddenHeaderValue(rawHeader: string, originalToken: string): void {
  const trimmed = rawHeader.trim();
  const sepCandidates = [trimmed.indexOf('='), trimmed.indexOf(':')].filter((idx) => idx >= 0);
  const sepIdx = sepCandidates.length > 0 ? Math.min(...sepCandidates) : trimmed.length;
  const headerName = trimmed.slice(0, sepIdx).trim().toLowerCase();

  if (
    headerName.startsWith('x-vault-') ||
    headerName === 'host' ||
    headerName === 'proxy-authorization' ||
    headerName === 'authorization' ||
    headerName === 'x-forwarded-host' ||
    headerName === 'x-forwarded-for'
  ) {
    throw new FlagGuardError('FORBIDDEN_HEADER', `Header "${headerName}" is forbidden`, {
      header: `${originalToken} (${headerName})`,
    });
  }
}

function isSimpleCommandWord(token: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(token);
}

function inspectCommandDepth(args: readonly string[]): {
  commandStartEndIdx: number;
  commandPath: string[];
} {
  if (args.length === 0) {
    return { commandStartEndIdx: 0, commandPath: [] };
  }

  let idx = 0;
  const pathTokens: string[] = [];
  const first = args[0];
  if (!first || first.startsWith('-')) {
    return { commandStartEndIdx: 0, commandPath: [] };
  }

  pathTokens.push(first);
  idx = 1;

  if (VAULT_PARENT_COMMANDS.has(first) && idx < args.length) {
    const second = args[idx];
    if (second && !second.startsWith('-') && isSimpleCommandWord(second)) {
      pathTokens.push(second);
      idx = 2;

      const grandchildren = SUBCOMMAND_CHAIN_CHILDREN[first];
      if (grandchildren?.has(second) && idx < args.length) {
        const third = args[idx];
        if (third && !third.startsWith('-') && isSimpleCommandWord(third)) {
          pathTokens.push(third);
          idx = 3;
        }
      }
    }
  }

  return { commandStartEndIdx: idx, commandPath: pathTokens };
}

function hasForbiddenFlagTokenBeforeTerminator(tokens: readonly string[]): string | undefined {
  for (const tok of tokens) {
    if (tok === '--') {
      break;
    }
    if (!tok.startsWith('-') || tok === '-') {
      continue;
    }
    const parsed = parseFlagToken(tok);
    if (FORBIDDEN_VAULT_FLAGS.has(parsed.name) || parsed.name === 'header') {
      return tok;
    }
  }
  return undefined;
}

function advanceOverValueArg(flagToken: string, nextToken: string | undefined): number {
  if (nextToken && nextToken.startsWith('-') && nextToken !== '-' && nextToken !== '--') {
    const nextParsed = parseFlagToken(nextToken);
    if (FORBIDDEN_VAULT_FLAGS.has(nextParsed.name) || nextParsed.name === 'header') {
      throw new FlagGuardError(
        'AMBIGUOUS_FLAG',
        `Ambiguous flag "${flagToken}" followed by sensitive token "${nextToken}"`,
        { flag: flagToken },
      );
    }
  }
  return 2;
}

export function validateVaultArgs(vaultArgs: readonly string[]): void {
  if (vaultArgs.length === 0) {
    return;
  }

  // Reject any forbidden flag placed before the subcommand.
  let preCmdIdx = 0;
  while (preCmdIdx < vaultArgs.length) {
    const tok = vaultArgs[preCmdIdx];
    if (!tok || tok === '--' || !tok.startsWith('-') || tok === '-') {
      break;
    }
    const parsed = parseFlagToken(tok);
    if (FORBIDDEN_VAULT_FLAGS.has(parsed.name)) {
      throw new FlagGuardError('FORBIDDEN_FLAG', `Forbidden Vault flag "${tok}"`, { flag: tok });
    }
    if (parsed.name === 'header') {
      const val = parsed.hasEquals ? (parsed.value ?? '') : (vaultArgs[preCmdIdx + 1] ?? '');
      checkForbiddenHeaderValue(val, tok);
      preCmdIdx += parsed.hasEquals ? 1 : 2;
      continue;
    }
    if (!parsed.hasEquals && KNOWN_VALUE_FLAGS.has(parsed.name)) {
      preCmdIdx += advanceOverValueArg(tok, vaultArgs[preCmdIdx + 1]);
      continue;
    }
    preCmdIdx += 1;
  }

  const afterPreFlags = vaultArgs.slice(preCmdIdx);
  const { commandStartEndIdx, commandPath } = inspectCommandDepth(afterPreFlags);

  if (commandPath[0] && BLOCKED_TOP_LEVEL_COMMANDS.has(commandPath[0])) {
    throw new FlagGuardError(
      'BLOCKED_VAULT_COMMAND',
      `Blocked Vault command "${commandPath[0]}"`,
      { command: commandPath[0] },
    );
  }
  if (commandPath[0] && commandPath[1]) {
    for (const [parent, sub] of BLOCKED_SUBCOMMAND_PAIRS) {
      if (commandPath[0] === parent && commandPath[1] === sub) {
        const full = `${parent} ${sub}`;
        throw new FlagGuardError('BLOCKED_VAULT_COMMAND', `Blocked Vault command "${full}"`, {
          command: full,
        });
      }
    }
  }

  // Scan the options region starting right after the command path up to the first positional arg or "--".
  let i = commandStartEndIdx;
  while (i < afterPreFlags.length) {
    const token = afterPreFlags[i];
    if (token === undefined) {
      break;
    }

    if (token === '--') {
      break;
    }

    if (!token.startsWith('-') || token === '-') {
      // First positional argument ends Go flag.FlagSet flag parsing.
      break;
    }

    const parsed = parseFlagToken(token);
    if (FORBIDDEN_VAULT_FLAGS.has(parsed.name)) {
      throw new FlagGuardError('FORBIDDEN_FLAG', `Forbidden Vault flag "${token}"`, {
        flag: token,
      });
    }

    if (parsed.name === 'header') {
      const headerVal = parsed.hasEquals ? (parsed.value ?? '') : (afterPreFlags[i + 1] ?? '');
      checkForbiddenHeaderValue(headerVal, token);
      i += parsed.hasEquals ? 1 : 2;
      continue;
    }

    if (parsed.hasEquals) {
      i += 1;
      continue;
    }

    if (KNOWN_BOOLEAN_FLAGS.has(parsed.name)) {
      i += 1;
      continue;
    }

    if (KNOWN_VALUE_FLAGS.has(parsed.name)) {
      // Skip its value argument (after fail-closed guard) and keep scanning options.
      i += advanceOverValueArg(token, afterPreFlags[i + 1]);
      continue;
    }

    // Unknown flag without "=": fail closed if any sensitive flag token appears later before "--".
    const sensitiveAhead = hasForbiddenFlagTokenBeforeTerminator(afterPreFlags.slice(i + 1));
    if (sensitiveAhead) {
      throw new FlagGuardError(
        'AMBIGUOUS_FLAG',
        `Ambiguous unknown flag "${token}" before "${sensitiveAhead}"`,
        { flag: token },
      );
    }
    break;
  }
}
