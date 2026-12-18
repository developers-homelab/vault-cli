import { formatLoginSummary } from '../../config/schema.js';
import { t } from '../../i18n/index.js';
import { writeLine, type CliRuntime } from '../context.js';

function padCell(value: string, width: number): string {
  return value + ' '.repeat(Math.max(1, width - value.length + 2));
}

export async function runConfigList(runtime: CliRuntime): Promise<void> {
  const config = await runtime.store.readConfig();
  const aliases = Object.keys(config.instances).sort();

  if (aliases.length === 0) {
    writeLine(runtime.stdout, t(runtime.language, 'configListEmpty'));
    return;
  }

  const hAlias = t(runtime.language, 'configListHeaderAlias');
  const hUrl = t(runtime.language, 'configListHeaderUrl');
  const hNs = t(runtime.language, 'configListHeaderNamespace');
  const hLogin = t(runtime.language, 'configListHeaderLogin');
  const hDef = t(runtime.language, 'configListHeaderDefault');

  const rows = aliases.map((alias) => {
    const inst = config.instances[alias]!;
    return {
      alias,
      url: inst.url,
      namespace: inst.namespace ?? '-',
      login: formatLoginSummary(inst.login),
      isDefault: config.currentInstance === alias ? '*' : '',
    };
  });

  const wAlias = Math.max(hAlias.length, ...rows.map((r) => r.alias.length));
  const wUrl = Math.max(hUrl.length, ...rows.map((r) => r.url.length));
  const wNs = Math.max(hNs.length, ...rows.map((r) => r.namespace.length));
  const wLogin = Math.max(hLogin.length, ...rows.map((r) => r.login.length));

  writeLine(
    runtime.stdout,
    `${padCell(hAlias, wAlias)}${padCell(hUrl, wUrl)}${padCell(hNs, wNs)}${padCell(hLogin, wLogin)}${hDef}`,
  );
  for (const row of rows) {
    writeLine(
      runtime.stdout,
      `${padCell(row.alias, wAlias)}${padCell(row.url, wUrl)}${padCell(row.namespace, wNs)}${padCell(row.login, wLogin)}${row.isDefault}`,
    );
  }

  const envOverride = runtime.env.VAULT_CLI_INSTANCE?.trim();
  if (envOverride) {
    writeLine(
      runtime.stdout,
      t(runtime.language, 'configListEnvOverrideNote', { alias: envOverride }),
    );
  }
}
