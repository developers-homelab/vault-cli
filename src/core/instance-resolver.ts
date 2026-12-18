import { computeCredentialScope } from '../auth/credential-key.js';
import type { InstanceLoginConfig, VaultCliConfig } from '../config/schema.js';

export type InstanceSource = 'explicit' | 'env' | 'config';

export interface ResolvedInstance {
  alias: string;
  url: string;
  namespace?: string;
  login?: InstanceLoginConfig;
  credentialScope: string;
  source: InstanceSource;
}

export type InstanceResolutionErrorCode =
  | 'INSTANCE_NOT_FOUND'
  | 'ENV_INSTANCE_NOT_FOUND'
  | 'NO_DEFAULT_INSTANCE';

export class InstanceResolutionError extends Error {
  readonly code: InstanceResolutionErrorCode;
  readonly details: Record<string, string>;

  constructor(
    code: InstanceResolutionErrorCode,
    message: string,
    details: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'InstanceResolutionError';
    this.code = code;
    this.details = details;
  }
}

export function resolveInstance(
  config: VaultCliConfig,
  explicitAlias: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedInstance {
  let alias: string | undefined;
  let source: InstanceSource;

  if (explicitAlias !== undefined) {
    alias = explicitAlias;
    source = 'explicit';
    if (!Object.hasOwn(config.instances, alias)) {
      throw new InstanceResolutionError('INSTANCE_NOT_FOUND', `Instance "${alias}" not found`, {
        alias,
      });
    }
  } else {
    const envAlias = env.VAULT_CLI_INSTANCE?.trim();
    if (envAlias) {
      alias = envAlias;
      source = 'env';
      if (!Object.hasOwn(config.instances, alias)) {
        throw new InstanceResolutionError(
          'ENV_INSTANCE_NOT_FOUND',
          `VAULT_CLI_INSTANCE="${alias}" not found`,
          { alias },
        );
      }
    } else if (config.currentInstance) {
      alias = config.currentInstance;
      source = 'config';
      if (!Object.hasOwn(config.instances, alias)) {
        throw new InstanceResolutionError('INSTANCE_NOT_FOUND', `Instance "${alias}" not found`, {
          alias,
        });
      }
    } else {
      throw new InstanceResolutionError(
        'NO_DEFAULT_INSTANCE',
        'No default Vault instance configured',
      );
    }
  }

  const instance = config.instances[alias]!;
  const credentialScope = computeCredentialScope(instance.url, instance.namespace);

  return {
    alias,
    url: instance.url,
    ...(instance.namespace ? { namespace: instance.namespace } : {}),
    ...(instance.login ? { login: instance.login } : {}),
    credentialScope,
    source,
  };
}
