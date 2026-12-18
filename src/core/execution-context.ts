import { ensureVaultHelperFiles } from '../auth/vault-config-file.js';
import { resolveExecutableOptionsFromEnv, type ExecutionContext } from './execution-types.js';
import { resolveVaultExecutable } from './executable-resolver.js';
import { validateVaultArgs } from './flag-guard.js';
import type { ResolvedInstance } from './instance-resolver.js';

export type { ExecutionContext } from './execution-types.js';

const COMMON_OS_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'TZ',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'BROWSER',
]);

const WINDOWS_OS_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'COMMONPROGRAMFILES',
  'WT_SESSION',
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
]);

const LINUX_OS_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CURRENT_DESKTOP',
  'XAUTHORITY',
]);

const DARWIN_OS_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'TERM_PROGRAM',
  'TERM_PROGRAM_VERSION',
  'SSH_AUTH_SOCK',
]);

const SAFE_VAULT_UX_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  'VAULT_FORMAT',
  'VAULT_CLI_NO_COLOR',
  'VAULT_CLIENT_TIMEOUT',
  'VAULT_MAX_RETRIES',
  'VAULT_RATE_LIMIT',
  'VAULT_LOG_LEVEL',
  'VAULT_LOG_FORMAT',
  'VAULT_WRAP_TTL',
  'VAULT_MFA',
]);

export type ExecutionWarning = 'VAULT_TOKEN_IGNORED';

export interface BuildSanitizedEnvOptions {
  baseEnv?: NodeJS.ProcessEnv;
  resolvedInstance: ResolvedInstance;
  vaultHclPath: string;
  platform?: NodeJS.Platform;
}

export interface SanitizedEnvResult {
  env: NodeJS.ProcessEnv;
  warnings: ExecutionWarning[];
}

function isEnvKeyAllowed(upperKey: string, platform: NodeJS.Platform): boolean {
  if (COMMON_OS_ENV_ALLOWLIST.has(upperKey) || SAFE_VAULT_UX_ENV_ALLOWLIST.has(upperKey)) {
    return true;
  }
  if (platform === 'win32') {
    return WINDOWS_OS_ENV_ALLOWLIST.has(upperKey);
  }
  if (platform === 'linux') {
    return LINUX_OS_ENV_ALLOWLIST.has(upperKey);
  }
  if (platform === 'darwin') {
    return DARWIN_OS_ENV_ALLOWLIST.has(upperKey);
  }
  return false;
}

export function buildSanitizedEnv(options: BuildSanitizedEnvOptions): SanitizedEnvResult {
  const baseEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const sanitized: NodeJS.ProcessEnv = {};
  const warnings: ExecutionWarning[] = [];
  let sawExternalToken = false;

  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    const upper = key.toUpperCase();

    if (upper === 'VAULT_TOKEN') {
      if (value.length > 0) {
        sawExternalToken = true;
      }
      continue;
    }

    if (upper === 'VAULT_CLI_LINUX_KEYRING') {
      const trimmed = value.trim();
      if (trimmed === 'secret-service' || trimmed === 'keyutils') {
        sanitized.VAULT_CLI_LINUX_KEYRING = trimmed;
      }
      continue;
    }

    if (isEnvKeyAllowed(upper, platform)) {
      sanitized[key] = value;
    }
  }

  if (sawExternalToken) {
    warnings.push('VAULT_TOKEN_IGNORED');
  }

  // Inject strict, wrapper-controlled boundary variables.
  sanitized.VAULT_ADDR = options.resolvedInstance.url;
  if (options.resolvedInstance.namespace) {
    sanitized.VAULT_NAMESPACE = options.resolvedInstance.namespace;
  } else {
    delete sanitized.VAULT_NAMESPACE;
  }
  sanitized.VAULT_CONFIG_PATH = options.vaultHclPath;
  sanitized.VAULT_CLI_CREDENTIAL_SCOPE = options.resolvedInstance.credentialScope;

  return { env: sanitized, warnings };
}

export interface PrepareExecutionContextOptions {
  resolvedInstance: ResolvedInstance;
  vaultArgs: readonly string[];
  baseEnv?: NodeJS.ProcessEnv;
  configDir?: string;
  vendorDir?: string;
  helperScriptPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  selfEntryPaths?: readonly string[];
}

export async function prepareExecutionContext(
  options: PrepareExecutionContextOptions,
): Promise<{ context: ExecutionContext; warnings: ExecutionWarning[] }> {
  const baseEnv = options.baseEnv ?? process.env;
  const platform = options.platform ?? process.platform;

  validateVaultArgs(options.vaultArgs);

  const executable = await resolveVaultExecutable(
    resolveExecutableOptionsFromEnv({
      env: baseEnv,
      platform,
      ...(options.arch ? { arch: options.arch } : {}),
      ...(options.vendorDir ? { vendorDir: options.vendorDir } : {}),
      ...(options.selfEntryPaths ? { selfEntryPaths: options.selfEntryPaths } : {}),
    }),
  );

  const helperFiles = await ensureVaultHelperFiles({
    platform,
    ...(options.configDir ? { configDir: options.configDir } : {}),
    ...(options.helperScriptPath ? { helperScriptPath: options.helperScriptPath } : {}),
  });

  const { env, warnings } = buildSanitizedEnv({
    baseEnv,
    resolvedInstance: options.resolvedInstance,
    vaultHclPath: helperFiles.vaultHclPath,
    platform,
  });

  return {
    context: {
      executable,
      args: [...options.vaultArgs],
      env,
    },
    warnings,
  };
}
