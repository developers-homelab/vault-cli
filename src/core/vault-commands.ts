import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Verified baseline top-level commands from official HashiCorp Vault v2.2.2 (`vault --help`)
 * plus standard CLI meta-commands `version` and `help`.
 */
export const BASELINE_VAULT_COMMANDS: ReadonlySet<string> = new Set([
  'version',
  'help',
  'read',
  'write',
  'delete',
  'list',
  'login',
  'agent',
  'server',
  'status',
  'unwrap',
  'audit',
  'auth',
  'debug',
  'events',
  'hcp',
  'kv',
  'lease',
  'monitor',
  'namespace',
  'operator',
  'patch',
  'path-help',
  'pki',
  'plugin',
  'policy',
  'print',
  'proxy',
  'secrets',
  'ssh',
  'token',
  'tpm',
  'transform',
  'transit',
  'version-history',
]);

/**
 * Top-level Vault commands that have subcommands before positional arguments/flags.
 */
export const VAULT_PARENT_COMMANDS: ReadonlySet<string> = new Set([
  'audit',
  'auth',
  'debug',
  'events',
  'hcp',
  'kv',
  'lease',
  'namespace',
  'operator',
  'pki',
  'plugin',
  'policy',
  'print',
  'secrets',
  'ssh',
  'token',
  'tpm',
  'transform',
  'transit',
]);

export const BLOCKED_TOP_LEVEL_COMMANDS: ReadonlySet<string> = new Set([
  'server',
  'agent',
  'proxy',
]);

export const BLOCKED_SUBCOMMAND_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['operator', 'migrate'],
  ['operator', 'diagnose'],
];

interface CachedDiscovery {
  executablePath: string;
  mtimeMs: number;
  size: number;
  commands: ReadonlySet<string>;
}

let cachedDiscovery: CachedDiscovery | undefined;

export function parseVaultHelpCommands(helpOutput: string): ReadonlySet<string> {
  const discovered = new Set<string>();
  let inCommandSection = false;

  for (const line of helpOutput.split(/\r?\n/)) {
    if (/^(?:Common commands|Other commands):/i.test(line.trim())) {
      inCommandSection = true;
      continue;
    }
    if (inCommandSection) {
      if (line.trim() !== '' && !/^\s/.test(line)) {
        inCommandSection = false;
        continue;
      }
      const match = /^\s{2,}([a-z][a-z0-9-]*)(?:\s{2,}|\s*$)/.exec(line);
      if (match?.[1]) {
        discovered.add(match[1]);
      }
    }
  }
  return discovered;
}

function buildMinimalProbeEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP']) {
    const val = baseEnv[key];
    if (val !== undefined) {
      env[key] = val;
    }
  }
  return env;
}

export async function getKnownVaultCommands(
  executablePath?: string,
): Promise<ReadonlySet<string>> {
  if (!executablePath) {
    return BASELINE_VAULT_COMMANDS;
  }

  const resolved = path.resolve(executablePath);
  try {
    const stat = await fs.stat(resolved);
    if (
      cachedDiscovery &&
      cachedDiscovery.executablePath === resolved &&
      cachedDiscovery.mtimeMs === stat.mtimeMs &&
      cachedDiscovery.size === stat.size
    ) {
      return cachedDiscovery.commands;
    }

    const helpText = await new Promise<string>((resolve) => {
      execFile(
        resolved,
        ['--help'],
        {
          shell: false,
          timeout: 4000,
          windowsHide: true,
          env: buildMinimalProbeEnv(),
          maxBuffer: 512 * 1024,
        },
        (_err, stdout, stderr) => {
          resolve(`${stdout}\n${stderr}`);
        },
      );
    });

    const parsed = parseVaultHelpCommands(helpText);
    const merged = new Set(BASELINE_VAULT_COMMANDS);
    for (const cmd of parsed) {
      merged.add(cmd);
    }

    cachedDiscovery = {
      executablePath: resolved,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      commands: merged,
    };
    return merged;
  } catch {
    return BASELINE_VAULT_COMMANDS;
  }
}

export function clearVaultCommandDiscoveryCache(): void {
  cachedDiscovery = undefined;
}
