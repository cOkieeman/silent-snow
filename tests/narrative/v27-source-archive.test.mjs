import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

// Exercise the real ZIP writer in a disposable tree. Only the manifest, names
// and checkout rules come from this workspace. No binaries, drafts or saves.
it("keeps both v28.1 source archives complete, private-data free and intact on a missing book", () => {
  const fixture = String.raw`
import runpy, shutil, tempfile, zipfile
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

story = '哀鸿·雪落无声_v28.1'
manifest = Path(story, '索引/装载.json')
with tempfile.TemporaryDirectory(prefix='snow-source-archive-') as tmp:
    root = Path(tmp)
    def put(name, value='sample'):
        path = root / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(value, encoding='utf8')
        return path

    script = 'frontend/scripts/build-all-in-one-zip.py'
    shutil.copyfile(script, put(script))
    shutil.copyfile('.gitattributes', put('.gitattributes'))
    put('frontend/package.json', '{"version":"0.0.1"}')
    put('frontend/public/media/v0.1/manifest.demo.json', '{"story_version":"v28.1"}')
    put('frontend/shared/storyBooks.mjs')
    put('frontend/shared/storyBooks.d.mts')
    put('frontend/scripts/ios/AppDelegate.template.swift')
    put('frontend/dist/placeholder')
    put('frontend/dist-android/android-engine.mjs')
    for suffix in ['绿色便携版.exe', 'Android_release.apk', 'Android_debug.apk']:
        put('frontend/release/雪落无声_0.0.1_' + suffix)
    original = [p for p in Path(story).rglob('*') if p.is_file()]
    assert len(original) == 51
    for p in original:
        put(p, p.as_posix())
    shutil.copyfile(manifest, root / manifest)
    put('哀鸿·雪落无声_v26.5/00_开团与主持手册.md')
    for path in ['frontend/.local-data/draft.json', 'frontend/.android-release/signing.jks',
                 'frontend/.env.builtin.local', 'frontend/ios/App/placeholder', 'frontend/android/placeholder',
                 'frontend/.writer-preview-data/story-override.json', 'tests/.local-data/fixture.txt',
                 'packages/test.sqlite-wal', 'frontend/runtime-preset.old', 'frontend/tsconfig.tsbuildinfo']:
        put(path, 'excluded')
    def build():
        with redirect_stdout(StringIO()):
            runpy.run_path(str(root / script), run_name='__main__')

    build()
    products = sorted(root.glob('*.zip'))
    assert len(products) == 2
    for product in products:
        prefix = '' if '纯源码包' in product.name else '03_完整项目源码与原稿/'
        with zipfile.ZipFile(product) as archive:
            entries = {item[len(prefix):] for item in archive.namelist() if item.startswith(prefix)}
            assert {item for item in entries if item.startswith(story + '/')} == {p.as_posix() for p in original}
            for p in original:
                assert archive.read(prefix + p.as_posix()) == (root / p).read_bytes()
            assert archive.read(prefix + '.gitattributes') == Path('.gitattributes').read_bytes()
            assert {'frontend/shared/storyBooks.mjs', 'frontend/shared/storyBooks.d.mts',
                    'frontend/scripts/ios/AppDelegate.template.swift'} <= entries
            assert '哀鸿·雪落无声_v26.5/00_开团与主持手册.md' not in entries
            assert all(archive.read(prefix + path) != b'excluded' for path in entries)
            readme = next(f for f in archive.namelist() if f.startswith('README_'))
            assert '默认故事基线 v28.1' in archive.read(readme).decode('utf8')
    saved = [p.read_bytes() for p in products]
    (root / story / '简本/15.md').unlink()
    try:
        build()
    except RuntimeError as error:
        assert '简本/15.md' in str(error), str(error)
    else:
        raise AssertionError('Missing source was not detected')
    assert saved == [p.read_bytes() for p in products]
    assert not list(root.glob('.snow-archive-*'))
`;
  const result = spawnSync(process.platform === "win32" ? "python" : "python3", ["-B", "-X", "utf8", "-c", fixture],
    { encoding: "utf8", windowsHide: true });
  expect(result.status, result.stderr).toBe(0);
}, 15_000);
