import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import {
  loadBuiltinProfiles, loadBuiltinProfilesFromEnvFile, loadEditorProfiles, resolveBuiltinProfile,
  encodeBuiltinProfilesPayload, decodeBuiltinProfilesPayload,
  toPublicBuiltinStatus, toSaveModelConfigInput
} from './builtinModelLoader.mjs';

function fixture(t, extra = '') {
  const root = mkdtempSync(path.join(tmpdir(), 'snow-profile-test-'));
  const file = path.join(root, '.env.builtin.local');
  const previous = process.env.aimami;
  const flash = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  t.onTestFinished(() => {
    if (flash === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = flash;
    if (previous === undefined) delete process.env.aimami;
    else process.env.aimami = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const slots = Array.from({ length: 7 }, (_, i) => {
    const prefix = i ? 'XUELUO_BUILTIN_' + (i + 1) + '_' : 'XUELUO_BUILTIN_';
    const model = i === 0 ? 'glm-5.3' : 'fixture-' + i;
    const base = i === 0 ? 'https://open.bigmodel.cn/api/coding/paas/v4' : 'https://example.invalid/v1';
    return prefix + 'MODEL=' + model + '\n' + prefix + 'BASE_URL=' + base + '\n' +
      prefix + 'API_KEY=fixture-only';
  });
  writeFileSync(file, [...slots, 'XUELUO_BUILTIN_DEFAULT=6', extra].join('\n'));
  return { root, file };
}

test('Astra defaults to separate GLM at runtime and keeps Sol selectable', t => {
  const { root, file } = fixture(t);
  delete process.env.aimami;
  assert.equal(loadBuiltinProfiles(root).length, 7);
  assert.equal(resolveBuiltinProfile(loadBuiltinProfiles(root)).id, 'builtin_6');
  process.env.aimami = '  ';
  assert.equal(loadBuiltinProfiles(root).length, 7);
  process.env.aimami = 'fixture-runtime-only';
  const profiles = loadBuiltinProfiles(root);
  assert.equal(profiles.length, 9);
  assert.equal(profiles.filter(p => p.is_default).length, 1);
  const primary = resolveBuiltinProfile(profiles);
  assert.equal(primary.id, 'builtin_aimami_astra');
  assert.equal(toPublicBuiltinStatus(profiles).model, 'gpt-6.3-astra');
  assert.equal(resolveBuiltinProfile(profiles, 'builtin_6').id, 'builtin_6');
  const astra = toSaveModelConfigInput(primary);
  assert.equal(astra.model, 'gpt-6.3-astra');
  assert.equal(astra.base_url, 'https://api.iiiiitoken.com/v1');
  assert.equal(astra.provider, 'openai_compatible');
  assert.equal(astra.extractor_model, 'glm-5.3');
  assert.equal(astra.extractor_provider, 'openai_compatible');
  assert.equal(astra.extractor_base_url, profiles[0].base_url);
  assert.ok(astra.extractor_api_key === profiles[0].api_key);
  assert.ok(astra.api_key === process.env.aimami);
  const selected = resolveBuiltinProfile(profiles, 'builtin_aimami_sol');
  assert.equal(selected.id, profiles[7].id);
  const config = toSaveModelConfigInput(selected);
  assert.equal(config.model, 'gpt-6.2-sol');
  assert.equal(config.base_url, 'https://api.iiiiitoken.com/v1');
  assert.equal(config.provider, 'openai_compatible');
  assert.equal(config.extractor_model, 'glm-5.3');
  assert.equal(config.extractor_provider, 'openai_compatible');
  assert.equal(config.extractor_base_url, profiles[0].base_url);
  assert.ok(config.extractor_api_key === profiles[0].api_key);
  assert.ok(config.api_key === process.env.aimami);
  const status = toPublicBuiltinStatus(profiles, { ...config, has_api_key: true });
  assert.equal(status.active_id, 'builtin_aimami_sol');
  assert.equal(status.profiles[7].label, 'GPT-6.2 Sol');
  assert.ok(!JSON.stringify(status).includes(process.env.aimami));
  assert.equal(loadBuiltinProfilesFromEnvFile(file).length, 7);
  assert.equal(resolveBuiltinProfile(loadBuiltinProfilesFromEnvFile(file)).id, 'builtin_6');
  assert.equal(loadBuiltinProfiles(path.join(root, 'empty')).length, 0);
});

test('an existing explicit Sol route takes precedence', t => {
  const { root } = fixture(t, [
    'XUELUO_BUILTIN_8_MODEL=gpt-6.2-sol',
    'XUELUO_BUILTIN_8_BASE_URL=https://api.iiiiitoken.com/v1/',
    'XUELUO_BUILTIN_8_API_KEY=fixture-only'
  ].join('\n'));
  process.env.aimami = 'fixture-runtime-only';
  const profiles = loadBuiltinProfiles(root);
  assert.equal(profiles.length, 9);
  assert.equal(profiles[7].id, 'builtin_8');
  assert.ok(profiles[7].api_key !== process.env.aimami);
  assert.equal(resolveBuiltinProfile(profiles).model, 'gpt-6.3-astra');
});

test('an explicit Astra without the GLM pairing never replaces the default', t => {
  const { root } = fixture(t, [
    'XUELUO_BUILTIN_8_MODEL=gpt-6.3-astra',
    'XUELUO_BUILTIN_8_BASE_URL=https://api.iiiiitoken.com/v1/',
    'XUELUO_BUILTIN_8_API_KEY=fixture-only'
  ].join('\n'));
  process.env.aimami = 'fixture-runtime-only';
  const profiles = loadBuiltinProfiles(root);
  assert.equal(profiles.filter(p => p.model === 'gpt-6.3-astra').length, 1);
  assert.equal(resolveBuiltinProfile(profiles).id, 'builtin_6');
});

test('runtime routes stay unavailable when slot 1 no longer points to GLM', t => {
  const { root } = fixture(t, 'XUELUO_BUILTIN_MODEL=other');
  process.env.aimami = 'fixture-runtime-only';
  assert.equal(loadBuiltinProfiles(root).length, 7);
});

test('private staging restores official Flash, keeps GLM and round-trips without host credentials', t => {
  const { file } = fixture(t, [
    'XUELUO_BUILTIN_6_PROVIDER=anthropic',
    'XUELUO_BUILTIN_6_BASE_URL=https://api.minimaxi.com/anthropic/v1',
    'XUELUO_BUILTIN_6_MODEL=DeepSeek-Flash'
  ].join('\n'));
  process.env.aimami = 'fixture-astra';
  assert.throws(() => loadEditorProfiles(file));
  process.env.DEEPSEEK_API_KEY = 'fixture-flash';
  const encoded = encodeBuiltinProfilesPayload(loadEditorProfiles(file));
  assert.equal(encoded.v, 3);
  assert.ok(!JSON.stringify(encoded).includes('fixture-'));
  delete process.env.aimami;
  delete process.env.DEEPSEEK_API_KEY;
  const profiles = decodeBuiltinProfilesPayload(encoded);
  assert.equal(resolveBuiltinProfile(profiles).model, 'gpt-6.3-astra');
  assert.equal(profiles[5].model, 'deepseek-flash');
  assert.equal(profiles[5].base_url, 'https://api.deepseek.com/v1');
  assert.ok(profiles[5].api_key === 'fixture-flash');
  assert.equal(profiles[5].extractor_model, 'glm-5.3');
  assert.ok(!JSON.stringify(toPublicBuiltinStatus(profiles)).includes('fixture-flash'));
  assert.equal(decodeBuiltinProfilesPayload({ ...encoded, tag: '' }).length, 0);
});
