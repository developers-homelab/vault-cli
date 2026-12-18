#!/usr/bin/env node
import * as fsSync from 'node:fs';
import * as readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import { CredentialStoreError, KeyringCredentialStore, type CredentialStore } from './auth/credential-store.js';
import { HelperConfigError } from './auth/vault-config-file.js';
import { ConfigError, type VaultCliConfig } from './config/schema.js';
import { ConfigStore } from './config/store.js';
import { runConfigAdd } from './commands/config/add.js';
import { runConfigCurrent } from './commands/config/current.js';
import { runConfigLang } from './commands/config/lang.js';
import { runConfigList } from './commands/config/list.js';
import { runConfigModify } from './commands/config/modify.js';
import { runConfigRemove } from './commands/config/remove.js';
import { runConfigUse } from './commands/config/use.js';
import { CliUserError, writeLine, type CliRuntime } from './commands/context.js';
import { runSetupCommand } from './commands/setup.js';
import { runVersionCommand } from './commands/version.js';
import { DispatchError, dispatchArgv } from './core/dispatcher.js';
import { ExecutableResolutionError, resolveVaultExecutable } from './core/executable-resolver.js';
import { prepareExecutionContext } from './core/execution-context.js';
import type { ExecutionContext } from './core/execution-types.js';
import { FlagGuardError } from './core/flag-guard.js';
import { InstanceResolutionError, resolveInstance } from './core/instance-resolver.js';
import { applyInstanceLoginDefaults } from './core/login-args.js';
import { getKnownVaultCommands } from './core/vault-commands.js';
import { executeVault } from './core/vault-executor.js';
import { resolveLanguage, t, type SupportedLanguage } from './i18n/index.js';
import { VaultInstallerError } from './vault-binary/installer.js';

export interface RunCliOverrides {
  env?: NodeJS.ProcessEnv;
  configDir?: string;
  vendorDir?: string;
  helperScriptPath?: string;
  isInteractive?: boolean;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  credentialStore?: CredentialStore;
  promptConfirm?: (question: string) => Promise<boolean>;
  vaultExecutor?: (ctx: ExecutionContext) => Promise<number>;
  selfEntryPaths?: readonly string[];
}

async function defaultPromptConfirm(
  question: string,
  stderr: NodeJS.WritableStream,
): Promise<boolean> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: stderr,
  });
  try {
    const answer = await rl.question(question);
    const normalized = answer.trim().toLowerCase();
    return normalized === 'y' || normalized === 'yes';
  } finally {
    rl.close();
  }
}

function formatAlignedRows(
  rows: ReadonlyArray<readonly [string, string]>,
  minColWidth = 30,
): string {
  const maxLeft = Math.max(minColWidth, ...rows.map(([left]) => left.length + 2));
  return rows
    .map(([left, right]) => `  ${left}${' '.repeat(Math.max(2, maxLeft - left.length))}${right}`)
    .join('\n');
}

function renderWrapperHelp(language: SupportedLanguage): string {
  const optionsRows: ReadonlyArray<readonly [string, string]> = [
    ['--lang <locale>', t(language, 'helpOptLang')],
    ['-V, --version', t(language, 'helpOptVersion')],
    ['-h, --help', t(language, 'helpOptHelp')],
  ];
  const wrapperRows: ReadonlyArray<readonly [string, string]> = [
    ['config <subcommand>', t(language, 'helpCmdConfig')],
    ['setup [options]', t(language, 'helpCmdSetup')],
    ['version', t(language, 'helpCmdVersion')],
  ];
  const passthroughRows: ReadonlyArray<readonly [string, string]> = [
    ['<vault-command> [args...]', t(language, 'helpPassDefault')],
    ['<instance> <command> [args]', t(language, 'helpPassExplicit')],
    ['-- <vault-command> [args...]', t(language, 'helpPassForce')],
  ];
  const sharedWidth = Math.max(
    30,
    ...[...optionsRows, ...wrapperRows, ...passthroughRows].map(([left]) => left.length + 2),
  );

  return [
    t(language, 'helpUsageLine'),
    '',
    t(language, 'helpDescription'),
    '',
    t(language, 'helpSectionOptions'),
    formatAlignedRows(optionsRows, sharedWidth),
    '',
    t(language, 'helpSectionWrapperCommands'),
    formatAlignedRows(wrapperRows, sharedWidth),
    '',
    t(language, 'helpSectionPassthrough'),
    formatAlignedRows(passthroughRows, sharedWidth),
    '',
    t(language, 'helpSectionExamples'),
    t(language, 'helpExamplesBody'),
    '',
    t(language, 'helpFooter'),
  ].join('\n');
}

function formatErrorMessage(err: unknown, language: SupportedLanguage): string {
  if (err instanceof CliUserError) {
    return t(language, err.key, err.params);
  }
  if (err instanceof ConfigError) {
    switch (err.code) {
      case 'CONFIG_CORRUPTED':
        return t(language, 'errConfigCorrupted', err.details);
      case 'CONFIG_UNSUPPORTED_VERSION':
        return t(language, 'errConfigUnsupportedVersion', err.details);
      case 'CONFIG_INVALID':
        return t(language, 'errConfigInvalid', err.details);
      case 'INVALID_ALIAS':
        return t(language, 'errInvalidAlias', err.details);
      case 'ALIAS_RESERVED':
        return t(language, 'errAliasReserved', err.details);
      case 'ALIAS_VAULT_CONFLICT':
        return t(language, 'errAliasVaultConflict', err.details);
      case 'INVALID_URL':
        return t(language, 'errInvalidUrl', err.details);
      case 'HTTP_NOT_ALLOWED':
        return t(language, 'errHttpNotAllowed', err.details);
      case 'INVALID_NAMESPACE':
        return t(language, 'errInvalidNamespace', err.details);
      case 'INVALID_LOGIN_CONFIG':
        return t(language, 'errInvalidLoginConfig', err.details);
      case 'FORBIDDEN_LOGIN_SECRET':
        return t(language, 'errForbiddenLoginSecret', err.details);
    }
  }
  if (err instanceof DispatchError) {
    switch (err.code) {
      case 'INVALID_LANGUAGE':
        return t(language, 'errInvalidLanguage', err.details);
      case 'MISSING_LANG_VALUE':
        return t(language, 'errMissingLangValue', err.details);
      case 'UNKNOWN_PREFIX_OPTION':
        return t(language, 'errUnknownPrefixOption', err.details);
      case 'MISSING_VAULT_COMMAND_AFTER_DASH_DASH':
        return t(language, 'errMissingVaultCommandAfterDashDash', err.details);
      case 'MISSING_VAULT_COMMAND_FOR_INSTANCE':
        return t(language, 'errMissingVaultCommandForInstance', err.details);
      case 'ALIAS_VAULT_CONFLICT':
        return t(language, 'errAliasVaultConflict', err.details);
      case 'UNKNOWN_COMMAND_OR_INSTANCE':
        return t(language, 'errUnknownCommandOrInstance', err.details);
    }
  }
  if (err instanceof InstanceResolutionError) {
    switch (err.code) {
      case 'INSTANCE_NOT_FOUND':
        return t(language, 'errInstanceNotFound', err.details);
      case 'ENV_INSTANCE_NOT_FOUND':
        return t(language, 'errEnvInstanceNotFound', err.details);
      case 'NO_DEFAULT_INSTANCE':
        return t(language, 'errNoDefaultInstance', err.details);
    }
  }
  if (err instanceof FlagGuardError) {
    switch (err.code) {
      case 'BLOCKED_VAULT_COMMAND':
        return t(language, 'errBlockedVaultCommand', err.details);
      case 'FORBIDDEN_FLAG':
        return t(language, 'errForbiddenFlag', err.details);
      case 'FORBIDDEN_HEADER':
        return t(language, 'errForbiddenHeader', err.details);
      case 'AMBIGUOUS_FLAG':
        return t(language, 'errAmbiguousFlag', err.details);
    }
  }
  if (err instanceof ExecutableResolutionError) {
    if (err.code === 'VAULT_BINARY_NOT_INSTALLED') {
      return t(language, 'errVaultBinaryNotInstalled', err.details);
    }
    return t(language, 'errVaultBinaryInvalid', err.details);
  }
  if (err instanceof HelperConfigError) {
    return t(language, 'errHelperNotReady', { reason: err.message });
  }
  if (err instanceof CredentialStoreError) {
    return t(language, 'errCredentialBackendUnavailable', { reason: err.message });
  }
  if (err instanceof VaultInstallerError) {
    switch (err.code) {
      case 'UNSUPPORTED_PLATFORM':
        return t(language, 'setupUnsupportedPlatform', err.details);
      case 'ARCHIVE_NOT_FOUND':
        return t(language, 'setupArchiveNotFound', err.details);
      case 'INVALID_MIRROR_URL':
        return t(language, 'setupInvalidMirrorUrl', err.details);
      case 'CHECKSUM_MISMATCH':
        return t(language, 'setupChecksumMismatch', err.details);
      case 'EXTRACTION_FAILED':
        return t(language, 'setupExtractionFailed', err.details);
      case 'DOWNLOAD_FAILED':
        return err.message;
    }
  }
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function collectAuthParam(value: string, prev: string[] = []): string[] {
  return [...prev, value];
}

function buildConfigProgram(runtime: CliRuntime): Command {
  const lang = runtime.language;
  const helpFlagDesc = t(lang, 'cmdHelpFlagDesc');

  const root = new Command('vault-cli');
  root.exitOverride();
  root.helpOption('-h, --help', helpFlagDesc);
  root.configureOutput({
    writeOut: (str) => runtime.stdout.write(str),
    writeErr: (str) => runtime.stderr.write(str),
  });

  const configCmd = root
    .command('config')
    .description(t(lang, 'cmdConfigDesc'))
    .helpOption('-h, --help', helpFlagDesc)
    .helpCommand('help [command]', t(lang, 'cmdHelpSubcmdDesc'));

  configCmd
    .command('add <instance>')
    .description(t(lang, 'cmdConfigAddDesc'))
    .requiredOption('--url <url>', t(lang, 'cmdConfigAddOptUrl'))
    .option('--namespace <namespace>', t(lang, 'cmdConfigAddOptNamespace'))
    .option('--method <method>', t(lang, 'cmdConfigOptMethod'))
    .option('--auth-path <path>', t(lang, 'cmdConfigOptAuthPath'))
    .option('--role <role>', t(lang, 'cmdConfigOptRole'))
    .option('--auth-param <key=value>', t(lang, 'cmdConfigOptAuthParam'), collectAuthParam)
    .helpOption('-h, --help', helpFlagDesc)
    .action(
      async (
        instance: string,
        opts: {
          url: string;
          namespace?: string;
          method?: string;
          authPath?: string;
          role?: string;
          authParam?: string[];
        },
      ) => {
        await runConfigAdd(runtime, instance, opts);
      },
    );

  configCmd
    .command('modify <instance>')
    .alias('m')
    .description(t(lang, 'cmdConfigModifyDesc'))
    .option('--url <url>', t(lang, 'cmdConfigModifyOptUrl'))
    .option('--namespace <namespace>', t(lang, 'cmdConfigModifyOptNamespace'))
    .option('--clear-namespace', t(lang, 'cmdConfigModifyOptClearNamespace'))
    .option('--method <method>', t(lang, 'cmdConfigOptMethod'))
    .option('--auth-path <path>', t(lang, 'cmdConfigOptAuthPath'))
    .option('--role <role>', t(lang, 'cmdConfigOptRole'))
    .option('--auth-param <key=value>', t(lang, 'cmdConfigOptAuthParam'), collectAuthParam)
    .option('--clear-login', t(lang, 'cmdConfigOptClearLogin'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(
      async (
        instance: string,
        opts: {
          url?: string;
          namespace?: string;
          clearNamespace?: boolean;
          method?: string;
          authPath?: string;
          role?: string;
          authParam?: string[];
          clearLogin?: boolean;
        },
      ) => {
        await runConfigModify(runtime, instance, opts);
      },
    );

  configCmd
    .command('list')
    .alias('ls')
    .description(t(lang, 'cmdConfigListDesc'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async () => {
      await runConfigList(runtime);
    });

  configCmd
    .command('remove <instance>')
    .alias('rm')
    .description(t(lang, 'cmdConfigRemoveDesc'))
    .option('-f, --force', t(lang, 'cmdConfigRemoveOptForce'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async (instance: string, opts: { force?: boolean }) => {
      await runConfigRemove(runtime, instance, opts);
    });

  configCmd
    .command('use <instance>')
    .description(t(lang, 'cmdConfigUseDesc'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async (instance: string) => {
      await runConfigUse(runtime, instance);
    });

  configCmd
    .command('current')
    .description(t(lang, 'cmdConfigCurrentDesc'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async () => {
      await runConfigCurrent(runtime);
    });

  configCmd
    .command('language <locale>')
    .alias('lang')
    .description(t(lang, 'cmdConfigLangDesc'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async (locale: string) => {
      await runConfigLang(runtime, locale);
    });

  return root;
}

function buildSetupProgram(runtime: CliRuntime): Command {
  const lang = runtime.language;
  const helpFlagDesc = t(lang, 'cmdHelpFlagDesc');

  const root = new Command('vault-cli');
  root.exitOverride();
  root.helpOption('-h, --help', helpFlagDesc);
  root.configureOutput({
    writeOut: (str) => runtime.stdout.write(str),
    writeErr: (str) => runtime.stderr.write(str),
  });

  root
    .command('setup')
    .description(t(lang, 'cmdSetupDesc'))
    .option('-f, --force', t(lang, 'cmdSetupOptForce'))
    .option('--archive <path>', t(lang, 'cmdSetupOptArchive'))
    .helpOption('-h, --help', helpFlagDesc)
    .action(async (opts: { force?: boolean; archive?: string }) => {
      await runSetupCommand(runtime, opts);
    });

  return root;
}

export async function runCli(
  rawArgv: readonly string[],
  overrides: RunCliOverrides = {},
): Promise<number> {
  const env = overrides.env ?? process.env;
  const stdout = overrides.stdout ?? process.stdout;
  const stderr = overrides.stderr ?? process.stderr;
  const isInteractive =
    overrides.isInteractive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const store = new ConfigStore(overrides.configDir);

  let language: SupportedLanguage = resolveLanguage({ env }).language;

  try {
    const config: VaultCliConfig = await store.readConfig();
    const initialLang = resolveLanguage({
      env,
      configLanguage: config.language,
    });
    language = initialLang.language;

    if (initialLang.invalidEnvLang) {
      writeLine(stderr, t(language, 'warnInvalidCliLang', { lang: initialLang.invalidEnvLang }));
    }

    let resolvedExecForDiscovery: string | undefined;
    try {
      resolvedExecForDiscovery = await resolveVaultExecutable({
        env,
        ...(overrides.vendorDir ? { vendorDir: overrides.vendorDir } : {}),
        ...(overrides.selfEntryPaths ? { selfEntryPaths: overrides.selfEntryPaths } : {}),
      });
    } catch {
      resolvedExecForDiscovery = undefined;
    }

    const vaultCommands = await getKnownVaultCommands(resolvedExecForDiscovery);
    const route = dispatchArgv(rawArgv, config, vaultCommands);

    if (route.cliLang) {
      language = route.cliLang;
      await store.updateConfig((cfg) => {
        cfg.language = route.cliLang!;
      });
    }

    const credentialStore =
      overrides.credentialStore ??
      new KeyringCredentialStore({ env, platform: process.platform });

    const runtime: CliRuntime = {
      store,
      credentialStore,
      language,
      env,
      isInteractive,
      stdout,
      stderr,
      promptConfirm:
        overrides.promptConfirm ?? ((q) => defaultPromptConfirm(q, stderr)),
      vaultCommands,
      ...(overrides.configDir ? { configDir: overrides.configDir } : {}),
      ...(overrides.vendorDir ? { vendorDir: overrides.vendorDir } : {}),
      ...(overrides.helperScriptPath ? { helperScriptPath: overrides.helperScriptPath } : {}),
      vaultExecutor: overrides.vaultExecutor ?? executeVault,
    };

    if (route.kind === 'help') {
      writeLine(stdout, renderWrapperHelp(language));
      return 0;
    }

    if (route.kind === 'version') {
      await runVersionCommand(runtime);
      return 0;
    }

    if (route.kind === 'config') {
      const program = buildConfigProgram(runtime);
      try {
        await program.parseAsync(['node', 'vault-cli', 'config', ...route.args]);
        return 0;
      } catch (err) {
        if (err instanceof CommanderError && err.code === 'commander.helpDisplayed') {
          return 0;
        }
        if (err instanceof CommanderError) {
          return err.exitCode || 1;
        }
        throw err;
      }
    }

    if (route.kind === 'setup') {
      const program = buildSetupProgram(runtime);
      try {
        await program.parseAsync(['node', 'vault-cli', 'setup', ...route.args]);
        return 0;
      } catch (err) {
        if (err instanceof CommanderError && err.code === 'commander.helpDisplayed') {
          return 0;
        }
        if (err instanceof CommanderError) {
          return err.exitCode || 1;
        }
        throw err;
      }
    }

    // route.kind === 'vault'
    const resolvedInstance = resolveInstance(config, route.explicitAlias, env);
    const effectiveVaultArgs = applyInstanceLoginDefaults(
      route.vaultArgs,
      resolvedInstance.login,
      route.forcePassthrough,
    );
    const { context, warnings } = await prepareExecutionContext({
      resolvedInstance,
      vaultArgs: effectiveVaultArgs,
      baseEnv: env,
      ...(overrides.configDir ? { configDir: overrides.configDir } : {}),
      ...(overrides.vendorDir ? { vendorDir: overrides.vendorDir } : {}),
      ...(overrides.helperScriptPath ? { helperScriptPath: overrides.helperScriptPath } : {}),
      ...(overrides.selfEntryPaths ? { selfEntryPaths: overrides.selfEntryPaths } : {}),
    });

    for (const warning of warnings) {
      if (warning === 'VAULT_TOKEN_IGNORED') {
        writeLine(stderr, t(language, 'warnExternalVaultTokenIgnored'));
      }
    }

    return await runtime.vaultExecutor(context);
  } catch (err) {
    if (err instanceof CommanderError) {
      if (err.code === 'commander.helpDisplayed') {
        return 0;
      }
      return err.exitCode || 1;
    }
    writeLine(stderr, formatErrorMessage(err, language));
    return err instanceof CliUserError ? err.exitCode : 1;
  }
}

function isExecutedDirectly(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    return fsSync.realpathSync(entryArg) === fsSync.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
