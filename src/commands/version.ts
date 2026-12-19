import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { probeBundledVaultVersion } from '../core/executable-resolver.js';
import { t } from '../i18n/index.js';
import { PINNED_VAULT_VERSION, resolvePackageRoot } from '../vault-binary/manifest.js';
import { writeLine, type CliRuntime } from './context.js';

export async function readWrapperPackageVersion(): Promise<string> {
  try {
    const pkgPath = path.join(resolvePackageRoot(), 'package.json');
    const raw = await fs.readFile(pkgPath, 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function runVersionCommand(runtime: CliRuntime): Promise<void> {
  const wrapperVersion = await readWrapperPackageVersion();
  const probe = await probeBundledVaultVersion({
    env: runtime.env,
    ...(runtime.vendorDir ? { vendorDir: runtime.vendorDir } : {}),
  });

  let vaultVersionDisplay: string;
  if (probe.status === 'ok') {
    vaultVersionDisplay = probe.versionText;
  } else if (probe.status === 'not-installed') {
    vaultVersionDisplay = t(runtime.language, 'versionVaultNotInstalled');
  } else {
    vaultVersionDisplay = t(runtime.language, 'versionVaultProbeFailed', {
      reason: probe.reason,
    });
  }

  writeLine(
    runtime.stdout,
    t(runtime.language, 'versionOutput', {
      wrapperVersion,
      vaultVersion: vaultVersionDisplay,
      pinnedVaultVersion: PINNED_VAULT_VERSION,
    }),
  );
}
