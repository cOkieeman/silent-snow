import { expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cachePackagedBooks, createOverlayStoryLoader } from './storyOverrideLoader.mjs';

it('keeps packaged story resources after extraction cleanup without masking live edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'snow-portable-'));
  try {
    const file = '详本/10.md';
    await mkdir(path.join(root, '详本'));
    await writeFile(path.join(root, file), '随包原文');
    await writeFile(path.join(root, 'unrelated.txt'), 'not a book');
    const books = await cachePackagedBooks(root);
    expect([...books.keys()]).toEqual([file]);
    const cfg = { enabled: false, mode: 'files', files: { [file]: '草稿' } };
    const loader = createOverlayStoryLoader(root, () => cfg, books);
    await unlink(path.join(root, file));
    expect(await loader.readText(file)).toBe('随包原文');
    (await loader.readBytes(file)).fill(0);
    cfg.enabled = true;
    expect(await loader.readText(file)).toBe('草稿');
    cfg.files[file] = '修订稿';
    expect(await loader.readText(file)).toBe('修订稿');
    cfg.enabled = false;
    expect(await loader.readText(file)).toBe('随包原文');
    await expect(loader.readText('../outside.md')).rejects.toThrow('STORY_PATH_OUT_OF_BOUNDS');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
