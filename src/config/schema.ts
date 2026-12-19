import { isSupportedLanguage, type SupportedLanguage } from '../i18n/index.js';

export const CONFIG_VERSION = 1 as const;

export const WRAPPER_RESERVED_COMMANDS: ReadonlySet<string> = new Set([
  'config',
  'setup',
  'version',
  'help',
]);

export const PROTOTYPE_POLLUTION_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

const FORBIDDEN_SECRET_FIELDS: ReadonlySet<string> = new Set([
  'token',
  'vault_token',
  'vaultToken',
  'password',
  'secret',
  'clientSecret',
  'client_secret',
  'apiKey',
  'api_key',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
]);

const ALIAS_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export type ConfigErrorCode =
  | 'CONFIG_CORRUPTED'
  | 'CONFIG_UNSUPPORTED_VERSION'
  | 'CONFIG_INVALID'
  | 'INVALID_ALIAS'
  | 'ALIAS_RESERVED'
  | 'ALIAS_VAULT_CONFLICT'
  | 'INVALID_URL'
  | 'HTTP_NOT_ALLOWED'
  | 'INVALID_NAMESPACE'
  | 'INVALID_LOGIN_CONFIG'
  | 'FORBIDDEN_LOGIN_SECRET';

export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  readonly details?: Record<string, string | number> | undefined;

  constructor(code: ConfigErrorCode, message: string, details?: Record<string, string | number>) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
    this.details = details;
  }
}

export interface InstanceLoginConfig {
  method?: string;
  path?: string;
  role?: string;
  params?: Record<string, string>;
}

export interface InstanceConfig {
  url: string;
  namespace?: string;
  login?: InstanceLoginConfig;
}

export interface VaultCliConfig {
  version: typeof CONFIG_VERSION;
  language?: SupportedLanguage;
  currentInstance?: string;
  instances: Record<string, InstanceConfig>;
}

export function createEmptyConfig(): VaultCliConfig {
  return {
    version: CONFIG_VERSION,
    instances: Object.create(null) as Record<string, InstanceConfig>,
  };
}

export function validateAlias(
  alias: string,
  vaultCommands: ReadonlySet<string> = new Set(),
): void {
  if (!ALIAS_PATTERN.test(alias) || PROTOTYPE_POLLUTION_KEYS.has(alias)) {
    throw new ConfigError('INVALID_ALIAS', `Invalid instance alias "${alias}"`, { alias });
  }
  if (WRAPPER_RESERVED_COMMANDS.has(alias)) {
    throw new ConfigError('ALIAS_RESERVED', `Alias "${alias}" is a reserved wrapper command`, {
      alias,
    });
  }
  if (vaultCommands.has(alias)) {
    throw new ConfigError(
      'ALIAS_VAULT_CONFLICT',
      `Alias "${alias}" conflicts with Vault command "${alias}"`,
      { alias },
    );
  }
}

export function normalizeVaultUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new ConfigError('INVALID_URL', 'Vault URL cannot be empty', { url: rawUrl });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ConfigError('INVALID_URL', `Invalid Vault URL "${rawUrl}"`, { url: rawUrl });
  }

  if (parsed.protocol === 'http:') {
    throw new ConfigError('HTTP_NOT_ALLOWED', `Insecure HTTP URL "${rawUrl}" is rejected`, {
      url: rawUrl,
    });
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new ConfigError('INVALID_URL', `Invalid Vault URL "${rawUrl}"`, { url: rawUrl });
  }

  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') {
    throw new ConfigError(
      'INVALID_URL',
      `Vault URL "${rawUrl}" must not contain credentials, query strings, or fragments`,
      { url: rawUrl },
    );
  }

  // Reject raw dot-segment traversal before WHATWG URL collapses them.
  const schemeEnd = trimmed.indexOf('://');
  const afterScheme = schemeEnd >= 0 ? trimmed.slice(schemeEnd + 3) : trimmed;
  const pathStart = afterScheme.indexOf('/');
  if (pathStart >= 0) {
    const rawPath = afterScheme.slice(pathStart);
    const rawSegments = rawPath.split('/');
    if (rawSegments.some((seg) => seg === '.' || seg === '..' || seg === '%2e' || seg === '%2E' || seg === '%2e%2e')) {
      throw new ConfigError('INVALID_URL', `Vault URL "${rawUrl}" contains invalid dot-path segments`, {
        url: rawUrl,
      });
    }
  }

  const host = parsed.hostname.toLowerCase();
  const port = parsed.port && parsed.port !== '443' ? `:${parsed.port}` : '';
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `https://${host}${port}${cleanPath}`;
}

export function normalizeVaultNamespace(rawNamespace: string | undefined): string | undefined {
  if (rawNamespace === undefined) {
    return undefined;
  }
  if (/[\x00-\x1f\x7f\s?#\\]/.test(rawNamespace)) {
    throw new ConfigError(
      'INVALID_NAMESPACE',
      `Invalid Vault namespace "${rawNamespace}"`,
      { namespace: rawNamespace },
    );
  }

  const trimmed = rawNamespace.replace(/^\/+|\/+$/g, '');
  if (trimmed === '' || trimmed === 'root') {
    return undefined;
  }

  const segments = trimmed.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ConfigError(
        'INVALID_NAMESPACE',
        `Invalid Vault namespace "${rawNamespace}"`,
        { namespace: rawNamespace },
      );
    }
  }

  return trimmed;
}

const LOGIN_METHOD_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const LOGIN_PARAM_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const FORBIDDEN_LOGIN_KEY_EXACT =
  /^(?:password|passwd|passcode|token|vault_token|jwt|secret|secret_id|client_secret|api_key|apikey|private_key|access_key|aws_secret_access_key|aws_session_token|totp|otp|pin|nonce|signature|pkcs7|credentials|bearer|authorization|auth_token|refresh_token|id_token)$/i;
const FORBIDDEN_LOGIN_KEY_SUBSTRING =
  /(?:secret|password|passwd|passcode|token|private_key|api_key)/i;
const VAULT_TOKEN_LITERAL_PATTERN = /^(?:hvs|hvb|hvr|s)\.[A-Za-z0-9._-]{8,}$/;
const JWT_LITERAL_PATTERN = /^eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function assertSafeLoginParamKey(key: string): void {
  if (!LOGIN_PARAM_KEY_PATTERN.test(key) || PROTOTYPE_POLLUTION_KEYS.has(key)) {
    throw new ConfigError('INVALID_LOGIN_CONFIG', `Invalid login parameter key "${key}"`, {
      reason: `invalid parameter key "${key}"`,
    });
  }
  if (FORBIDDEN_LOGIN_KEY_EXACT.test(key) || FORBIDDEN_LOGIN_KEY_SUBSTRING.test(key)) {
    throw new ConfigError(
      'FORBIDDEN_LOGIN_SECRET',
      `Storing secret login parameter "${key}" in config is forbidden`,
      { key },
    );
  }
}

function assertSafeLoginValue(key: string, value: string): void {
  if (/[\x00-\x1f\x7f]/.test(value)) {
    throw new ConfigError(
      'INVALID_LOGIN_CONFIG',
      `Login parameter "${key}" contains invalid control characters`,
      { reason: `control characters in "${key}"` },
    );
  }
  const trimmed = value.trim();
  if (VAULT_TOKEN_LITERAL_PATTERN.test(trimmed) || JWT_LITERAL_PATTERN.test(trimmed)) {
    throw new ConfigError(
      'FORBIDDEN_LOGIN_SECRET',
      `Storing token/JWT literal in login parameter "${key}" is forbidden`,
      { key },
    );
  }
}

export function parseAuthParam(raw: string): [string, string] {
  const eqIdx = raw.indexOf('=');
  if (eqIdx <= 0) {
    throw new ConfigError(
      'INVALID_LOGIN_CONFIG',
      `Invalid auth parameter "${raw}". Expected key=value.`,
      { reason: `expected key=value, got "${raw}"` },
    );
  }
  const key = raw.slice(0, eqIdx).trim();
  const value = raw.slice(eqIdx + 1);
  if (value.length === 0) {
    throw new ConfigError(
      'INVALID_LOGIN_CONFIG',
      `Auth parameter "${key}" cannot have an empty value`,
      { reason: `empty value for "${key}"` },
    );
  }
  assertSafeLoginParamKey(key);
  assertSafeLoginValue(key, value);
  return [key, value];
}

export function normalizeLoginConfig(
  raw: InstanceLoginConfig | undefined,
): InstanceLoginConfig | undefined {
  if (!raw) {
    return undefined;
  }

  let method: string | undefined;
  if (raw.method !== undefined) {
    const trimmed = raw.method.trim();
    if (!LOGIN_METHOD_PATTERN.test(trimmed)) {
      throw new ConfigError('INVALID_LOGIN_CONFIG', `Invalid auth method "${raw.method}"`, {
        reason: `invalid auth method "${raw.method}"`,
      });
    }
    method = trimmed;
  }

  let authPath: string | undefined;
  if (raw.path !== undefined) {
    if (
      /[\x00-\x1f\x7f\s?#\\]/.test(raw.path) ||
      raw.path.startsWith('-') ||
      raw.path.includes('..') ||
      raw.path.includes('//')
    ) {
      throw new ConfigError('INVALID_LOGIN_CONFIG', `Invalid auth path "${raw.path}"`, {
        reason: `invalid auth path "${raw.path}"`,
      });
    }
    const trimmedPath = raw.path.replace(/^\/+|\/+$/g, '');
    if (!trimmedPath) {
      throw new ConfigError('INVALID_LOGIN_CONFIG', 'Auth path cannot be empty', {
        reason: 'empty auth path',
      });
    }
    authPath = trimmedPath;
  }

  let role: string | undefined;
  if (raw.role !== undefined) {
    const trimmedRole = raw.role.trim();
    if (!trimmedRole || /[\x00-\x1f\x7f\s]/.test(trimmedRole) || trimmedRole.startsWith('-')) {
      throw new ConfigError('INVALID_LOGIN_CONFIG', `Invalid auth role "${raw.role}"`, {
        reason: `invalid auth role "${raw.role}"`,
      });
    }
    assertSafeLoginValue('role', trimmedRole);
    role = trimmedRole;
  }

  let params: Record<string, string> | undefined;
  if (raw.params !== undefined) {
    const cleanParams = Object.create(null) as Record<string, string>;
    let paramCount = 0;
    for (const [k, v] of Object.entries(raw.params)) {
      assertSafeLoginParamKey(k);
      assertSafeLoginValue(k, v);
      if (v.length === 0) {
        throw new ConfigError('INVALID_LOGIN_CONFIG', `Login parameter "${k}" cannot be empty`, {
          reason: `empty value for "${k}"`,
        });
      }
      if (k === 'role') {
        if (role === undefined) {
          assertSafeLoginValue('role', v);
          if (/[\x00-\x1f\x7f\s]/.test(v) || v.startsWith('-')) {
            throw new ConfigError('INVALID_LOGIN_CONFIG', `Invalid auth role "${v}"`, {
              reason: `invalid auth role "${v}"`,
            });
          }
          role = v;
        }
        continue;
      }
      cleanParams[k] = v;
      paramCount += 1;
    }
    if (paramCount > 0) {
      params = cleanParams;
    }
  }

  if (method === undefined && authPath === undefined && role === undefined && params === undefined) {
    return undefined;
  }

  const normalized: InstanceLoginConfig = {};
  if (method !== undefined) {
    normalized.method = method;
  }
  if (authPath !== undefined) {
    normalized.path = authPath;
  }
  if (role !== undefined) {
    normalized.role = role;
  }
  if (params !== undefined) {
    normalized.params = params;
  }
  return normalized;
}

export function formatLoginSummary(login: InstanceLoginConfig | undefined): string {
  if (!login) {
    return '-';
  }
  const kvParts: string[] = [];
  if (login.path) {
    kvParts.push(`path=${login.path}`);
  }
  if (login.role) {
    kvParts.push(`role=${login.role}`);
  }
  if (login.params) {
    for (const key of Object.keys(login.params).sort()) {
      kvParts.push(`${key}=${login.params[key]!}`);
    }
  }
  if (login.method && kvParts.length > 0) {
    return `${login.method} (${kvParts.join(', ')})`;
  }
  if (login.method) {
    return login.method;
  }
  return kvParts.length > 0 ? kvParts.join(', ') : '-';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

export function parseConfig(rawText: string, filePath = 'config.json'): VaultCliConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ConfigError('CONFIG_CORRUPTED', `Corrupted JSON in "${filePath}"`, { path: filePath });
  }

  if (!isPlainObject(parsed)) {
    throw new ConfigError('CONFIG_INVALID', 'Root value must be a JSON object', {
      path: filePath,
      reason: 'root must be a JSON object',
    });
  }

  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_SECRET_FIELDS.has(key)) {
      throw new ConfigError('CONFIG_INVALID', `Forbidden secret field "${key}" in config`, {
        path: filePath,
        reason: `forbidden secret field "${key}"`,
      });
    }
    if (key !== 'version' && key !== 'language' && key !== 'currentInstance' && key !== 'instances') {
      throw new ConfigError('CONFIG_INVALID', `Unknown field "${key}" in config`, {
        path: filePath,
        reason: `unknown field "${key}"`,
      });
    }
  }

  if (typeof parsed.version !== 'number' || !Number.isInteger(parsed.version)) {
    throw new ConfigError('CONFIG_INVALID', 'Missing or invalid numeric config version', {
      path: filePath,
      reason: 'invalid version field',
    });
  }
  if (parsed.version !== CONFIG_VERSION) {
    throw new ConfigError(
      'CONFIG_UNSUPPORTED_VERSION',
      `Unsupported config version ${parsed.version}`,
      { path: filePath, version: parsed.version },
    );
  }

  const config = createEmptyConfig();

  if (parsed.language !== undefined) {
    if (typeof parsed.language !== 'string' || !isSupportedLanguage(parsed.language)) {
      throw new ConfigError('CONFIG_INVALID', 'Invalid language in config', {
        path: filePath,
        reason: 'unsupported language',
      });
    }
    config.language = parsed.language;
  }

  if (parsed.instances !== undefined) {
    if (!isPlainObject(parsed.instances)) {
      throw new ConfigError('CONFIG_INVALID', '"instances" must be an object', {
        path: filePath,
        reason: '"instances" must be an object',
      });
    }

    for (const [alias, rawInstance] of Object.entries(parsed.instances)) {
      if (!ALIAS_PATTERN.test(alias) || PROTOTYPE_POLLUTION_KEYS.has(alias)) {
        throw new ConfigError('CONFIG_INVALID', `Invalid alias "${alias}" in config`, {
          path: filePath,
          reason: `invalid alias "${alias}"`,
        });
      }
      if (!isPlainObject(rawInstance)) {
        throw new ConfigError('CONFIG_INVALID', `Instance "${alias}" must be an object`, {
          path: filePath,
          reason: `instance "${alias}" must be an object`,
        });
      }
      for (const instKey of Object.keys(rawInstance)) {
        if (FORBIDDEN_SECRET_FIELDS.has(instKey)) {
          throw new ConfigError(
            'CONFIG_INVALID',
            `Forbidden secret field "${instKey}" in instance "${alias}"`,
            {
              path: filePath,
              reason: `forbidden secret field "${instKey}" in instance "${alias}"`,
            },
          );
        }
        if (instKey !== 'url' && instKey !== 'namespace' && instKey !== 'login') {
          throw new ConfigError(
            'CONFIG_INVALID',
            `Unknown field "${instKey}" in instance "${alias}"`,
            {
              path: filePath,
              reason: `unknown field "${instKey}" in instance "${alias}"`,
            },
          );
        }
      }
      if (typeof rawInstance.url !== 'string') {
        throw new ConfigError('CONFIG_INVALID', `Instance "${alias}" missing string "url"`, {
          path: filePath,
          reason: `instance "${alias}" missing string url`,
        });
      }
      if (rawInstance.namespace !== undefined && typeof rawInstance.namespace !== 'string') {
        throw new ConfigError('CONFIG_INVALID', `Instance "${alias}" namespace must be a string`, {
          path: filePath,
          reason: `instance "${alias}" namespace must be a string`,
        });
      }

      let normalizedLogin: InstanceLoginConfig | undefined;
      if (rawInstance.login !== undefined) {
        if (!isPlainObject(rawInstance.login)) {
          throw new ConfigError('CONFIG_INVALID', `Instance "${alias}" login must be an object`, {
            path: filePath,
            reason: `instance "${alias}" login must be an object`,
          });
        }
        const rawLogin = rawInstance.login;
        for (const loginKey of Object.keys(rawLogin)) {
          if (FORBIDDEN_SECRET_FIELDS.has(loginKey)) {
            throw new ConfigError(
              'FORBIDDEN_LOGIN_SECRET',
              `Forbidden secret field "${loginKey}" in instance "${alias}" login`,
              { key: loginKey },
            );
          }
          if (
            loginKey !== 'method' &&
            loginKey !== 'path' &&
            loginKey !== 'role' &&
            loginKey !== 'params'
          ) {
            throw new ConfigError(
              'CONFIG_INVALID',
              `Unknown field "${loginKey}" in instance "${alias}" login`,
              {
                path: filePath,
                reason: `unknown login field "${loginKey}" in instance "${alias}"`,
              },
            );
          }
        }
        for (const strField of ['method', 'path', 'role'] as const) {
          if (rawLogin[strField] !== undefined && typeof rawLogin[strField] !== 'string') {
            throw new ConfigError(
              'CONFIG_INVALID',
              `Instance "${alias}" login.${strField} must be a string`,
              {
                path: filePath,
                reason: `instance "${alias}" login.${strField} must be a string`,
              },
            );
          }
        }
        let parsedParams: Record<string, string> | undefined;
        if (rawLogin.params !== undefined) {
          if (!isPlainObject(rawLogin.params)) {
            throw new ConfigError(
              'CONFIG_INVALID',
              `Instance "${alias}" login.params must be an object`,
              {
                path: filePath,
                reason: `instance "${alias}" login.params must be an object`,
              },
            );
          }
          parsedParams = Object.create(null) as Record<string, string>;
          for (const [pk, pv] of Object.entries(rawLogin.params)) {
            if (typeof pv !== 'string') {
              throw new ConfigError(
                'CONFIG_INVALID',
                `Instance "${alias}" login.params["${pk}"] must be a string`,
                {
                  path: filePath,
                  reason: `instance "${alias}" login.params["${pk}"] must be a string`,
                },
              );
            }
            parsedParams[pk] = pv;
          }
        }
        normalizedLogin = normalizeLoginConfig({
          ...(typeof rawLogin.method === 'string' ? { method: rawLogin.method } : {}),
          ...(typeof rawLogin.path === 'string' ? { path: rawLogin.path } : {}),
          ...(typeof rawLogin.role === 'string' ? { role: rawLogin.role } : {}),
          ...(parsedParams !== undefined ? { params: parsedParams } : {}),
        });
      }

      const canonicalUrl = normalizeVaultUrl(rawInstance.url);
      const canonicalNamespace = normalizeVaultNamespace(rawInstance.namespace);
      const entry: InstanceConfig = { url: canonicalUrl };
      if (canonicalNamespace) {
        entry.namespace = canonicalNamespace;
      }
      if (normalizedLogin) {
        entry.login = normalizedLogin;
      }
      config.instances[alias] = entry;
    }
  }

  if (parsed.currentInstance !== undefined) {
    if (typeof parsed.currentInstance !== 'string' || !Object.hasOwn(config.instances, parsed.currentInstance)) {
      throw new ConfigError(
        'CONFIG_INVALID',
        '"currentInstance" must reference a registered instance',
        {
          path: filePath,
          reason: 'currentInstance does not match a registered instance',
        },
      );
    }
    config.currentInstance = parsed.currentInstance;
  }

  return config;
}

export function serializeConfig(config: VaultCliConfig): string {
  const cleanInstances: Record<string, InstanceConfig> = {};
  for (const alias of Object.keys(config.instances).sort()) {
    const inst = config.instances[alias];
    if (!inst) {
      continue;
    }
    const cleanInst: InstanceConfig = { url: inst.url };
    if (inst.namespace !== undefined) {
      cleanInst.namespace = inst.namespace;
    }
    if (inst.login !== undefined) {
      const cleanLogin: InstanceLoginConfig = {};
      if (inst.login.method !== undefined) {
        cleanLogin.method = inst.login.method;
      }
      if (inst.login.path !== undefined) {
        cleanLogin.path = inst.login.path;
      }
      if (inst.login.role !== undefined) {
        cleanLogin.role = inst.login.role;
      }
      if (inst.login.params !== undefined) {
        const sortedParams: Record<string, string> = {};
        for (const pk of Object.keys(inst.login.params).sort()) {
          sortedParams[pk] = inst.login.params[pk]!;
        }
        if (Object.keys(sortedParams).length > 0) {
          cleanLogin.params = sortedParams;
        }
      }
      if (Object.keys(cleanLogin).length > 0) {
        cleanInst.login = cleanLogin;
      }
    }
    cleanInstances[alias] = cleanInst;
  }

  const out: Record<string, unknown> = {
    version: CONFIG_VERSION,
  };
  if (config.language !== undefined) {
    out.language = config.language;
  }
  if (config.currentInstance !== undefined) {
    out.currentInstance = config.currentInstance;
  }
  out.instances = cleanInstances;

  return `${JSON.stringify(out, null, 2)}\n`;
}
