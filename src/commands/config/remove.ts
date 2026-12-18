import { computeCredentialScope } from '../../auth/credential-key.js';
import { t } from '../../i18n/index.js';
import { CliUserError, isScopeReferenced, writeLine, type CliRuntime } from '../context.js';

export interface RemoveCommandOptions {
  force?: boolean;
}

export async function runConfigRemove(
  runtime: CliRuntime,
  alias: string,
  options: RemoveCommandOptions = {},
): Promise<void> {
  const initialConfig = await runtime.store.readConfig();
  if (!Object.hasOwn(initialConfig.instances, alias)) {
    throw new CliUserError('errInstanceNotFound', { alias });
  }

  if (!options.force) {
    if (!runtime.isInteractive) {
      throw new CliUserError('configRemoveNonInteractiveError');
    }
    const existing = initialConfig.instances[alias]!;
    const confirmed = await runtime.promptConfirm(
      t(runtime.language, 'configRemoveConfirmPrompt', { alias, url: existing.url }),
    );
    if (!confirmed) {
      writeLine(runtime.stdout, t(runtime.language, 'configRemoveCancelled'));
      return;
    }
  }

  const { result } = await runtime.store.updateConfig((config) => {
    if (!Object.hasOwn(config.instances, alias)) {
      throw new CliUserError('errInstanceNotFound', { alias });
    }
    const existing = config.instances[alias]!;
    const scope = computeCredentialScope(existing.url, existing.namespace);
    delete config.instances[alias];

    const clearedDefault = config.currentInstance === alias;
    if (clearedDefault) {
      delete config.currentInstance;
    }

    const stillReferenced = isScopeReferenced(config, scope);
    return { scope, clearedDefault, stillReferenced };
  });

  writeLine(runtime.stdout, t(runtime.language, 'configRemoveSuccess', { alias }));
  if (result.clearedDefault) {
    writeLine(runtime.stdout, t(runtime.language, 'configRemoveClearedDefault'));
  }

  if (result.stillReferenced) {
    writeLine(runtime.stderr, t(runtime.language, 'configRemoveCacheRetained', { alias }));
  } else {
    try {
      await runtime.credentialStore.erase(result.scope);
      writeLine(runtime.stderr, t(runtime.language, 'configRemoveCacheCleared', { alias }));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      writeLine(
        runtime.stderr,
        t(runtime.language, 'configRemoveCacheEraseFailed', { reason }),
      );
    }
  }
}
