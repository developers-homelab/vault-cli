import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { en } from '../../src/i18n/en.js';
import { resolveLanguage, t, type SupportedLanguage } from '../../src/i18n/index.js';
import { ja } from '../../src/i18n/ja.js';
import { zhTW } from '../../src/i18n/zh-TW.js';
import { runCli } from '../../src/index.js';

test('en, zh-TW, and ja catalogs contain identical non-empty message keys', () => {
  const enKeys = Object.keys(en).sort();
  const zhKeys = Object.keys(zhTW).sort();
  const jaKeys = Object.keys(ja).sort();

  assert.deepEqual(zhKeys, enKeys);
  assert.deepEqual(jaKeys, enKeys);

  for (const key of enKeys) {
    assert.ok(en[key as keyof typeof en].length > 0, `Empty en key: ${key}`);
    assert.ok(zhTW[key as keyof typeof zhTW].length > 0, `Empty zh-TW key: ${key}`);
    assert.ok(ja[key as keyof typeof ja].length > 0, `Empty ja key: ${key}`);
  }
});

test('resolveLanguage enforces --lang > VAULT_CLI_LANG > config.language > system locale > en', () => {
  assert.equal(
    resolveLanguage({
      cliLang: 'ja',
      env: { VAULT_CLI_LANG: 'zh-TW', LANG: 'en_US.UTF-8' },
      configLanguage: 'en',
      systemLocale: 'en-US',
    }).language,
    'ja',
  );

  assert.equal(
    resolveLanguage({
      env: { VAULT_CLI_LANG: 'zh-TW', LANG: 'ja_JP.UTF-8' },
      configLanguage: 'en',
      systemLocale: 'en-US',
    }).language,
    'zh-TW',
  );

  assert.equal(
    resolveLanguage({
      env: { LANG: 'ja_JP.UTF-8' },
      configLanguage: 'zh-TW',
      systemLocale: 'en-US',
    }).language,
    'zh-TW',
  );

  assert.equal(
    resolveLanguage({
      env: { LANG: 'zh_TW.UTF-8' },
      systemLocale: 'en-US',
    }).language,
    'zh-TW',
  );

  assert.equal(
    resolveLanguage({
      env: {},
      systemLocale: 'fr-FR',
    }).language,
    'en',
  );

  const invalidEnv = resolveLanguage({
    env: { VAULT_CLI_LANG: 'invalid-lang' },
    configLanguage: 'ja',
  });
  assert.equal(invalidEnv.language, 'ja');
  assert.equal(invalidEnv.invalidEnvLang, 'invalid-lang');
});

test('t interpolates placeholders safely across locales', () => {
  const msg = t('zh-TW', 'configAddSuccess', {
    alias: 'staging',
    url: 'https://vault.example.com',
  });
  assert.match(msg, /staging/);
  assert.match(msg, /https:\/\/vault\.example\.com/);
});

test('CLI renders localized top-level, config, and setup help and supports long/short config aliases', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-cli-help-test-'));
  try {
    const invoke = async (argv: string[], lang: SupportedLanguage = 'en') => {
      const stdoutStream = new PassThrough();
      const stderrStream = new PassThrough();
      let stdout = '';
      let stderr = '';
      stdoutStream.on('data', (c) => {
        stdout += String(c);
      });
      stderrStream.on('data', (c) => {
        stderr += String(c);
      });
      const code = await runCli(argv, {
        configDir: tempDir,
        env: { VAULT_CLI_LANG: lang },
        stdout: stdoutStream,
        stderr: stderrStream,
      });
      return { code, stdout, stderr };
    };

    for (const lang of ['en', 'zh-TW', 'ja'] as const) {
      const topHelp = await invoke(['--help'], lang);
      assert.equal(topHelp.code, 0);
      assert.equal(topHelp.stderr, '');
      assert.match(topHelp.stdout, /Usage: vault-cli \[options\] \[instance\] <command> \[args\.\.\.\]/);
      assert.match(topHelp.stdout, /--lang <locale>/);
      assert.match(topHelp.stdout, /config <subcommand>/);
      assert.match(topHelp.stdout, /-- <vault-command>/);

      const cfgHelp = await invoke(['config', '--help'], lang);
      assert.equal(cfgHelp.code, 0);
      assert.match(cfgHelp.stdout, /modify\|m/);
      assert.match(cfgHelp.stdout, /list\|ls/);
      assert.match(cfgHelp.stdout, /remove\|rm/);
      assert.match(cfgHelp.stdout, /language\|lang/);

      const setupHelp = await invoke(['setup', '--help'], lang);
      assert.equal(setupHelp.code, 0);
      assert.match(setupHelp.stdout, /--archive <path>/);
    }

    // Verify long aliases ("config list", "config remove", "config language") work seamlessly.
    assert.equal((await invoke(['config', 'add', 'demo', '--url', 'https://vault.example.com'])).code, 0);
    const listOut = await invoke(['config', 'list']);
    assert.equal(listOut.code, 0);
    assert.match(listOut.stdout, /demo/);
    assert.equal((await invoke(['config', 'language', 'zh-TW'])).code, 0);
    assert.equal((await invoke(['config', 'remove', 'demo', '--force'])).code, 0);
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
