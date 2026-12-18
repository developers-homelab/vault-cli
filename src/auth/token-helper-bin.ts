#!/usr/bin/env node
import { KeyringCredentialStore } from './credential-store.js';
import { runTokenHelper } from './token-helper.js';

async function readAllStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const action = process.argv[2];

try {
  const store = new KeyringCredentialStore({ env: process.env, platform: process.platform });
  const exitCode = await runTokenHelper({
    action,
    env: process.env,
    readStdin: readAllStdin,
    writeStdout: (chunk) => {
      process.stdout.write(chunk);
    },
    writeStderr: (chunk) => {
      process.stderr.write(chunk);
    },
    store,
  });
  process.exitCode = exitCode;
} catch (err) {
  const message = err instanceof Error ? err.message : 'Credential store initialization failed';
  process.stderr.write(`Token helper fatal error: ${message}\n`);
  process.exitCode = 1;
}
