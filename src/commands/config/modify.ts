import { computeCredentialScope } from '../../auth/credential-key.js';
import {
  formatLoginSummary,
  normalizeVaultNamespace,
  normalizeVaultUrl,
  type InstanceConfig,
} from '../../config/schema.js';
import { t } from '../../i18n/index.js';
import {
  CliUserError,
  buildMergedLoginConfig,
  hasLoginFlags,
  isScopeReferenced,
  writeLine,
  type CliRuntime,
  type LoginCliFlags,
} from '../context.js';

export interface ModifyCommandOptions extends LoginCliFlags {
  url?: string;
  namespace?: string;
  clearNamespace?: boolean;
}

export async function runConfigModify(
  runtime: CliRuntime,
  alias: string,
  options: ModifyCommandOptions,
): Promise<void> {
  const loginChangeRequested = hasLoginFlags(options);
  if (
    options.url === undefined &&
    options.namespace === undefined &&
    !options.clearNamespace &&
    !loginChangeRequested
  ) {
    throw new CliUserError('configModifyNoChanges', { alias });
  }

  const nextUrlCandidate =
    options.url !== undefined ? normalizeVaultUrl(options.url) : undefined;
  const nextNamespaceCandidate = options.clearNamespace
    ? undefined
    : options.namespace !== undefined
      ? normalizeVaultNamespace(options.namespace)
      : undefined;

  const { result } = await runtime.store.updateConfig((config) => {
    if (!Object.hasOwn(config.instances, alias)) {
      throw new CliUserError('errInstanceNotFound', { alias });
    }

    const existing = config.instances[alias]!;
    const oldScope = computeCredentialScope(existing.url, existing.namespace);

    const updatedUrl = nextUrlCandidate ?? existing.url;
    const updatedNamespace = options.clearNamespace
      ? undefined
      : options.namespace !== undefined
        ? nextNamespaceCandidate
        : existing.namespace;

    const updatedLogin = loginChangeRequested
      ? buildMergedLoginConfig(existing.login, options)
      : existing.login;

    const updatedEntry: InstanceConfig = { url: updatedUrl };
    if (updatedNamespace) {
      updatedEntry.namespace = updatedNamespace;
    }
    if (updatedLogin) {
      updatedEntry.login = updatedLogin;
    }
    config.instances[alias] = updatedEntry;

    const newScope = computeCredentialScope(updatedUrl, updatedNamespace);
    const scopeChanged = oldScope !== newScope;
    const oldScopeStillReferenced =
      scopeChanged && isScopeReferenced(config, oldScope);

    return {
      updatedUrl,
      updatedLogin,
      oldScope,
      scopeChanged,
      oldScopeStillReferenced,
    };
  });

  writeLine(
    runtime.stdout,
    t(runtime.language, 'configModifySuccess', { alias, url: result.updatedUrl }),
  );

  if (options.clearLogin) {
    writeLine(runtime.stdout, t(runtime.language, 'configModifyLoginCleared'));
  } else if (loginChangeRequested && result.updatedLogin) {
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configModifyLoginUpdated', {
        login: formatLoginSummary(result.updatedLogin),
      }),
    );
  }

  if (result.scopeChanged) {
    writeLine(runtime.stderr, t(runtime.language, 'configModifyScopeChanged', { alias }));
    if (result.oldScopeStillReferenced) {
      writeLine(runtime.stderr, t(runtime.language, 'configModifyOldCacheRetained'));
    } else {
      try {
        await runtime.credentialStore.erase(result.oldScope);
        writeLine(runtime.stderr, t(runtime.language, 'configModifyOldCacheCleared'));
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        writeLine(
          runtime.stderr,
          t(runtime.language, 'configModifyCacheEraseFailed', { reason }),
        );
      }
    }
  }
}
