import type { VaultCliConfig } from '../config/schema.js';
import { isSupportedLanguage, type SupportedLanguage } from '../i18n/index.js';

export type DispatchErrorCode =
  | 'INVALID_LANGUAGE'
  | 'MISSING_LANG_VALUE'
  | 'UNKNOWN_PREFIX_OPTION'
  | 'MISSING_VAULT_COMMAND_AFTER_DASH_DASH'
  | 'MISSING_VAULT_COMMAND_FOR_INSTANCE'
  | 'ALIAS_VAULT_CONFLICT'
  | 'UNKNOWN_COMMAND_OR_INSTANCE';

export class DispatchError extends Error {
  readonly code: DispatchErrorCode;
  readonly details: Record<string, string>;

  constructor(code: DispatchErrorCode, message: string, details: Record<string, string> = {}) {
    super(message);
    this.name = 'DispatchError';
    this.code = code;
    this.details = details;
  }
}

export type DispatchRoute =
  | {
      kind: 'help';
      cliLang?: SupportedLanguage;
    }
  | {
      kind: 'version';
      cliLang?: SupportedLanguage;
    }
  | {
      kind: 'config';
      cliLang?: SupportedLanguage;
      args: string[];
    }
  | {
      kind: 'setup';
      cliLang?: SupportedLanguage;
      args: string[];
    }
  | {
      kind: 'vault';
      cliLang?: SupportedLanguage;
      forcePassthrough: boolean;
      explicitAlias?: string;
      vaultArgs: string[];
    };

export function dispatchArgv(
  rawArgv: readonly string[],
  config: VaultCliConfig,
  knownVaultCommands: ReadonlySet<string>,
): DispatchRoute {
  let cliLang: SupportedLanguage | undefined;
  let index = 0;

  // Parse wrapper prefix options strictly before the first non-option or "--".
  while (index < rawArgv.length) {
    const token = rawArgv[index];
    if (token === undefined) {
      break;
    }
    if (token === '--') {
      const afterDashDash = rawArgv.slice(index + 1);
      if (afterDashDash.length === 0) {
        throw new DispatchError(
          'MISSING_VAULT_COMMAND_AFTER_DASH_DASH',
          'Expected a Vault command after "--"',
        );
      }
      return {
        kind: 'vault',
        ...(cliLang ? { cliLang } : {}),
        forcePassthrough: true,
        vaultArgs: [...afterDashDash],
      };
    }

    if (token === '--help' || token === '-h') {
      return cliLang ? { kind: 'help', cliLang } : { kind: 'help' };
    }
    if (token === '--version' || token === '-V') {
      return cliLang ? { kind: 'version', cliLang } : { kind: 'version' };
    }

    if (token === '--lang') {
      const next = rawArgv[index + 1];
      if (!next || next === '--' || next.startsWith('-')) {
        throw new DispatchError('MISSING_LANG_VALUE', 'Option "--lang" requires a value');
      }
      if (!isSupportedLanguage(next)) {
        throw new DispatchError('INVALID_LANGUAGE', `Unsupported language "${next}"`, {
          lang: next,
        });
      }
      cliLang = next;
      index += 2;
      continue;
    }

    if (token.startsWith('--lang=')) {
      const value = token.slice('--lang='.length);
      if (!value) {
        throw new DispatchError('MISSING_LANG_VALUE', 'Option "--lang" requires a value');
      }
      if (!isSupportedLanguage(value)) {
        throw new DispatchError('INVALID_LANGUAGE', `Unsupported language "${value}"`, {
          lang: value,
        });
      }
      cliLang = value;
      index += 1;
      continue;
    }

    if (token.startsWith('-')) {
      throw new DispatchError(
        'UNKNOWN_PREFIX_OPTION',
        `Unknown wrapper option "${token}"`,
        { option: token },
      );
    }

    break;
  }

  const remaining = rawArgv.slice(index);
  if (remaining.length === 0) {
    return cliLang ? { kind: 'help', cliLang } : { kind: 'help' };
  }

  const first = remaining[0];
  if (!first) {
    return cliLang ? { kind: 'help', cliLang } : { kind: 'help' };
  }

  if (first === 'config') {
    return {
      kind: 'config',
      ...(cliLang ? { cliLang } : {}),
      args: remaining.slice(1),
    };
  }
  if (first === 'setup') {
    return {
      kind: 'setup',
      ...(cliLang ? { cliLang } : {}),
      args: remaining.slice(1),
    };
  }
  if (first === 'version' && remaining.length === 1) {
    return cliLang ? { kind: 'version', cliLang } : { kind: 'version' };
  }
  if (first === 'help' && remaining.length === 1) {
    return cliLang ? { kind: 'help', cliLang } : { kind: 'help' };
  }

  const isRegisteredAlias = Object.hasOwn(config.instances, first);
  const isKnownVaultCommand = knownVaultCommands.has(first);

  if (isRegisteredAlias && isKnownVaultCommand) {
    throw new DispatchError(
      'ALIAS_VAULT_CONFLICT',
      `Instance alias "${first}" conflicts with Vault command "${first}"`,
      { alias: first },
    );
  }

  if (isRegisteredAlias) {
    const rest = remaining.slice(1);
    if (rest.length === 0) {
      throw new DispatchError(
        'MISSING_VAULT_COMMAND_FOR_INSTANCE',
        `Instance "${first}" requires a Vault command`,
        { alias: first },
      );
    }
    return {
      kind: 'vault',
      ...(cliLang ? { cliLang } : {}),
      forcePassthrough: false,
      explicitAlias: first,
      vaultArgs: rest,
    };
  }

  if (isKnownVaultCommand) {
    return {
      kind: 'vault',
      ...(cliLang ? { cliLang } : {}),
      forcePassthrough: false,
      vaultArgs: remaining,
    };
  }

  throw new DispatchError(
    'UNKNOWN_COMMAND_OR_INSTANCE',
    `Unknown instance or Vault command "${first}"`,
    { token: first },
  );
}
