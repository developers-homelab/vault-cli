import { computeCredentialScope } from '../auth/credential-key.js';
import type { CredentialStore } from '../auth/credential-store.js';
import {
  normalizeLoginConfig,
  parseAuthParam,
  type InstanceLoginConfig,
  type VaultCliConfig,
} from '../config/schema.js';
import type { ConfigStore } from '../config/store.js';
import type { ExecutionContext } from '../core/execution-types.js';
import type { SupportedLanguage } from '../i18n/index.js';
import { t, type MessageKey } from '../i18n/index.js';

export class CliUserError extends Error {
  readonly key: MessageKey;
  readonly params: Record<string, string | number> | undefined;
  readonly exitCode: number;

  constructor(
    key: MessageKey,
    params?: Record<string, string | number>,
    exitCode = 1,
  ) {
    super(t('en', key, params));
    this.name = 'CliUserError';
    this.key = key;
    this.params = params;
    this.exitCode = exitCode;
  }
}

export interface CliRuntime {
  store: ConfigStore;
  credentialStore: CredentialStore;
  language: SupportedLanguage;
  env: NodeJS.ProcessEnv;
  isInteractive: boolean;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  promptConfirm: (question: string) => Promise<boolean>;
  vaultCommands: ReadonlySet<string>;
  configDir?: string;
  vendorDir?: string;
  helperScriptPath?: string;
  vaultExecutor: (ctx: ExecutionContext) => Promise<number>;
}

export function writeLine(stream: NodeJS.WritableStream, line = ''): void {
  stream.write(`${line}\n`);
}

export interface LoginCliFlags {
  method?: string;
  authPath?: string;
  role?: string;
  authParam?: string[];
  clearLogin?: boolean;
}

export function hasLoginFlags(opts: LoginCliFlags): boolean {
  return (
    opts.method !== undefined ||
    opts.authPath !== undefined ||
    opts.role !== undefined ||
    (opts.authParam !== undefined && opts.authParam.length > 0) ||
    Boolean(opts.clearLogin)
  );
}

export function buildMergedLoginConfig(
  existing: InstanceLoginConfig | undefined,
  opts: LoginCliFlags,
): InstanceLoginConfig | undefined {
  const hasSetFields =
    opts.method !== undefined ||
    opts.authPath !== undefined ||
    opts.role !== undefined ||
    (opts.authParam !== undefined && opts.authParam.length > 0);

  if (opts.clearLogin) {
    if (hasSetFields) {
      throw new CliUserError('configModifyConflictingClearLogin');
    }
    return undefined;
  }

  const nextParams = Object.create(null) as Record<string, string>;
  if (existing?.params) {
    for (const [k, v] of Object.entries(existing.params)) {
      nextParams[k] = v;
    }
  }

  let nextRole = existing?.role;
  if (opts.authParam) {
    for (const rawParam of opts.authParam) {
      const [k, v] = parseAuthParam(rawParam);
      if (k === 'role') {
        nextRole = v;
      } else {
        nextParams[k] = v;
      }
    }
  }

  if (opts.role !== undefined) {
    nextRole = opts.role;
  }

  const nextMethod = opts.method !== undefined ? opts.method : existing?.method;
  const nextPath = opts.authPath !== undefined ? opts.authPath : existing?.path;

  return normalizeLoginConfig({
    ...(nextMethod !== undefined ? { method: nextMethod } : {}),
    ...(nextPath !== undefined ? { path: nextPath } : {}),
    ...(nextRole !== undefined ? { role: nextRole } : {}),
    ...(Object.keys(nextParams).length > 0 ? { params: nextParams } : {}),
  });
}

export function isScopeReferenced(
  config: VaultCliConfig,
  scope: string,
  excludeAlias?: string,
): boolean {
  for (const [alias, inst] of Object.entries(config.instances)) {
    if (alias === excludeAlias || !inst) {
      continue;
    }
    if (computeCredentialScope(inst.url, inst.namespace) === scope) {
      return true;
    }
  }
  return false;
}
