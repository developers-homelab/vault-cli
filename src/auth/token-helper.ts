import { isValidCredentialScope } from './credential-key.js';
import type { CredentialStore } from './credential-store.js';

export interface TokenHelperIo {
  action: string | undefined;
  env: NodeJS.ProcessEnv;
  readStdin: () => Promise<string>;
  writeStdout: (chunk: string) => void;
  writeStderr: (chunk: string) => void;
  store: CredentialStore;
}

export async function runTokenHelper(io: TokenHelperIo): Promise<number> {
  const { action, env, readStdin, writeStdout, writeStderr, store } = io;

  if (action !== 'get' && action !== 'store' && action !== 'erase') {
    writeStderr(`Invalid token helper action "${action ?? ''}". Expected get, store, or erase.\n`);
    return 1;
  }

  const scope = env.VAULT_CLI_CREDENTIAL_SCOPE;
  if (!isValidCredentialScope(scope)) {
    writeStderr(
      'Missing or invalid VAULT_CLI_CREDENTIAL_SCOPE. Refusing to access credentials without a validated scope.\n',
    );
    return 1;
  }

  try {
    if (action === 'get') {
      const token = await store.get(scope);
      if (token !== null && token.length > 0) {
        writeStdout(token);
      }
      return 0;
    }

    if (action === 'store') {
      const rawStdin = await readStdin();
      const token = rawStdin.replace(/[\r\n]+$/, '');
      if (token.trim().length === 0) {
        writeStderr('Refusing to store an empty token.\n');
        return 1;
      }
      await store.store(scope, token);
      return 0;
    }

    await store.erase(scope);
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Credential operation failed';
    writeStderr(`Token helper ${action} failed: ${message}\n`);
    return 1;
  }
}
