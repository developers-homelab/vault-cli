import { Entry, type EntryOptions, type LinuxStore } from '@napi-rs/keyring';
import { CREDENTIAL_SERVICE } from './credential-key.js';

export interface CredentialStore {
  get(key: string): Promise<string | null>;
  store(key: string, token: string): Promise<void>;
  erase(key: string): Promise<void>;
}

export type CredentialStoreErrorCode = 'BACKEND_UNAVAILABLE' | 'STORAGE_ERROR';

export class CredentialStoreError extends Error {
  readonly code: CredentialStoreErrorCode;

  constructor(code: CredentialStoreErrorCode, message: string) {
    super(message);
    this.name = 'CredentialStoreError';
    this.code = code;
  }
}

export interface KeyringAdapter {
  getPassword(service: string, key: string): string | null;
  setPassword(service: string, key: string, value: string): void;
  deletePassword(service: string, key: string): boolean;
}

export interface KeyringStoreOptions {
  service?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  chunkThresholdBytes?: number;
  adapter?: KeyringAdapter;
}

const CHUNK_PREFIX = 'v1:chunked:';
const DEFAULT_CHUNK_THRESHOLD_BYTES = 1000;

export function resolveLinuxKeyringStore(
  env: NodeJS.ProcessEnv = process.env,
): LinuxStore {
  const requested = env.VAULT_CLI_LINUX_KEYRING?.trim();
  if (!requested || requested === 'secret-service') {
    return 'secret-service';
  }
  if (requested === 'keyutils') {
    return 'keyutils';
  }
  throw new CredentialStoreError(
    'BACKEND_UNAVAILABLE',
    `Unsupported VAULT_CLI_LINUX_KEYRING="${requested}". Allowed values: secret-service, keyutils.`,
  );
}

function createDefaultAdapter(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): KeyringAdapter {
  const entryOptions: EntryOptions | undefined =
    platform === 'linux'
      ? { linux: { store: resolveLinuxKeyringStore(env) } }
      : undefined;

  return {
    getPassword(service: string, key: string): string | null {
      const entry = new Entry(service, key, entryOptions);
      return entry.getPassword();
    },
    setPassword(service: string, key: string, value: string): void {
      const entry = new Entry(service, key, entryOptions);
      entry.setPassword(value);
    },
    deletePassword(service: string, key: string): boolean {
      const entry = new Entry(service, key, entryOptions);
      return entry.deletePassword();
    },
  };
}

function sanitizeErrorMessage(err: unknown): string {
  if (err instanceof CredentialStoreError) {
    return err.message;
  }
  if (err instanceof Error) {
    const code = (err as Error & { code?: unknown }).code;
    const prefix = typeof code === 'string' && code ? `[${code}] ` : '';
    return `${prefix}${err.message}`;
  }
  return 'Unknown credential store error';
}

function classifyError(err: unknown): CredentialStoreError {
  if (err instanceof CredentialStoreError) {
    return err;
  }
  const msg = sanitizeErrorMessage(err);
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : '';
  if (
    code === 'NoStorageAccess' ||
    code === 'PlatformFailure' ||
    /secret service|dbus|keychain|keyring|locked|no storage/i.test(msg)
  ) {
    return new CredentialStoreError('BACKEND_UNAVAILABLE', msg);
  }
  return new CredentialStoreError('STORAGE_ERROR', msg);
}

function splitUtf8Chunks(value: string, maxChunkBytes: number): string[] {
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of value) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (chBytes > maxChunkBytes) {
      throw new CredentialStoreError('STORAGE_ERROR', 'Single character exceeds chunk size limit');
    }
    if (currentBytes + chBytes > maxChunkBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function parseChunkCount(manifestValue: string | null): number | undefined {
  if (!manifestValue || !manifestValue.startsWith(CHUNK_PREFIX)) {
    return undefined;
  }
  const countStr = manifestValue.slice(CHUNK_PREFIX.length);
  if (!/^\d+$/.test(countStr)) {
    return undefined;
  }
  const count = Number.parseInt(countStr, 10);
  return Number.isSafeInteger(count) && count > 0 && count <= 512 ? count : undefined;
}

export class KeyringCredentialStore implements CredentialStore {
  private readonly service: string;
  private readonly chunkThresholdBytes: number;
  private readonly adapter: KeyringAdapter;

  constructor(options: KeyringStoreOptions = {}) {
    const env = options.env ?? process.env;
    const platform = options.platform ?? process.platform;
    this.service = options.service ?? CREDENTIAL_SERVICE;
    this.chunkThresholdBytes = options.chunkThresholdBytes ?? DEFAULT_CHUNK_THRESHOLD_BYTES;
    this.adapter = options.adapter ?? createDefaultAdapter(env, platform);
  }

  async get(key: string): Promise<string | null> {
    try {
      const primary = this.adapter.getPassword(this.service, key);
      if (primary === null) {
        return null;
      }
      const chunkCount = parseChunkCount(primary);
      if (chunkCount === undefined) {
        return primary;
      }

      const parts: string[] = [];
      for (let i = 0; i < chunkCount; i += 1) {
        const part = this.adapter.getPassword(this.service, `${key}:${i}`);
        if (part === null) {
          throw new CredentialStoreError(
            'STORAGE_ERROR',
            `Incomplete chunked credential (${i}/${chunkCount})`,
          );
        }
        parts.push(part);
      }
      return parts.join('');
    } catch (err) {
      throw classifyError(err);
    }
  }

  async store(key: string, token: string): Promise<void> {
    try {
      const previousPrimary = this.adapter.getPassword(this.service, key);
      const previousCount = parseChunkCount(previousPrimary) ?? 0;

      const totalBytes = Buffer.byteLength(token, 'utf8');
      if (totalBytes <= this.chunkThresholdBytes) {
        this.adapter.setPassword(this.service, key, token);
        this.eraseExtraChunks(key, 0, previousCount);
        return;
      }

      const chunks = splitUtf8Chunks(token, this.chunkThresholdBytes);
      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i];
        if (chunk !== undefined) {
          this.adapter.setPassword(this.service, `${key}:${i}`, chunk);
        }
      }
      this.adapter.setPassword(this.service, key, `${CHUNK_PREFIX}${chunks.length}`);
      this.eraseExtraChunks(key, chunks.length, previousCount);
    } catch (err) {
      throw classifyError(err);
    }
  }

  async erase(key: string): Promise<void> {
    try {
      const existing = this.adapter.getPassword(this.service, key);
      const chunkCount = parseChunkCount(existing) ?? 0;

      this.adapter.deletePassword(this.service, key);
      for (let i = 0; i < chunkCount; i += 1) {
        this.adapter.deletePassword(this.service, `${key}:${i}`);
      }
      // Clean up any leftover trailing chunks if a previous write was interrupted.
      let probeIndex = chunkCount;
      while (probeIndex < 512) {
        const deleted = this.adapter.deletePassword(this.service, `${key}:${probeIndex}`);
        if (!deleted) {
          break;
        }
        probeIndex += 1;
      }
    } catch (err) {
      throw classifyError(err);
    }
  }

  private eraseExtraChunks(key: string, fromIndex: number, previousCount: number): void {
    for (let i = fromIndex; i < previousCount; i += 1) {
      this.adapter.deletePassword(this.service, `${key}:${i}`);
    }
  }
}
