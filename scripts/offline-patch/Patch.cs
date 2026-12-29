using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;

// The old client is always opened read-only. No app launch, network or save access.
static class Patch {
    static readonly string Title = "雪落无声  ·  " + Release.Channel + "升级到 " + Release.Version;
    static readonly string Wrong = "这个文件与" + Release.Channel + "补丁不匹配。\n请选择未修改的同版游戏 EXE 或原安装包 APK。也可以直接领取对应的完整包。";
    static readonly string Damaged = "补丁校验失败，请重新获取补丁。原文件已保留。";

    sealed class Entry {
        public long OldSize, Size;
        public string OldHash, Hash, Name, Version;
        public int Offset, Length;

        public Entry(string row) {
            string[] f = row.Split('\t');
            if (f.Length != 8) throw new InvalidDataException(Damaged);
            OldSize = long.Parse(f[0], CultureInfo.InvariantCulture);
            OldHash = f[1];
            Version = f[2];
            Name = f[3];
            Size = long.Parse(f[4], CultureInfo.InvariantCulture);
            Hash = f[5];
            Offset = int.Parse(f[6], CultureInfo.InvariantCulture);
            Length = int.Parse(f[7], CultureInfo.InvariantCulture);
            if (Name != Path.GetFileName(Name) || !(Name.EndsWith(".exe") || Name.EndsWith(".apk")) ||
                OldSize <= 0 || Size <= 0 || Offset < 0 || Length <= 0 || Length % 8 != 0 ||
                (long)Offset + Length > Release.Pool) throw new InvalidDataException(Damaged);
        }
    }

    static string Hash(Stream s) {
        s.Position = 0;
        using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(s)).Replace("-", "").ToLowerInvariant();
    }

    static Stream Resource(string name, string expected) {
        var s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (s == null) throw new InvalidDataException(Damaged);
        if (Hash(s) != expected) { s.Dispose(); throw new InvalidDataException(Damaged); }
        s.Position = 0;
        return s;
    }

    static Entry[] Entries() {
        using (var r = new StreamReader(Resource("index", Release.IndexHash), Encoding.UTF8))
            return r.ReadToEnd().Split('\n').Select(x => new Entry(x)).ToArray();
    }

    static void WriteNew(Entry row, Stream old, FileStream output) {
        using (var patch = Resource("data", Release.DataHash))
        using (var recipes = new BinaryReader(patch)) {
            var buffer = new byte[128 * 1024];
            for (int i = row.Offset; i < row.Offset + row.Length; i += 8) {
                patch.Position = i;
                uint start = recipes.ReadUInt32();
                int length = recipes.ReadInt32();
                bool literal = (start & 0x80000000U) != 0;
                Stream from = literal ? patch : old;
                long pos = literal ? (long)Release.Pool + (start & 0x7fffffffU) : start;
                if (length <= 0 || pos + length > from.Length || output.Position + length > row.Size)
                    throw new InvalidDataException(Damaged);
                from.Position = pos;
                while (length > 0) {
                    int read = from.Read(buffer, 0, Math.Min(length, buffer.Length));
                    if (read <= 0) throw new InvalidDataException(Damaged);
                    output.Write(buffer, 0, read);
                    length -= read;
                }
            }
            output.Flush(true);
            if (output.Length != row.Size || Hash(output) != row.Hash) throw new InvalidDataException(Damaged);
        }
    }

    static string Apply(Entry[] rows, string source, string folder) {
        string ext = Path.GetExtension(source).ToLowerInvariant();
        if (ext != ".exe" && ext != ".apk") throw new InvalidDataException(Wrong);
        using (var old = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read)) {
            var candidates = rows.Where(r => r.OldSize == old.Length && Path.GetExtension(r.Name) == ext).ToArray();
            if (candidates.Length == 0) throw new InvalidDataException(Wrong);
            string oldHash = Hash(old);
            var row = candidates.FirstOrDefault(r => r.OldHash == oldHash);
            if (row == null) throw new InvalidDataException(Wrong);

            string dest = Path.Combine(folder, row.Name);
            if (File.Exists(dest)) {
                using (var current = File.OpenRead(dest)) {
                    if (current.Length == row.Size && Hash(current) == row.Hash) return dest;
                }
                throw new IOException("同名文件已存在，已保留原文件。请选择另一个文件夹。");
            }
            string tmp = Path.Combine(folder, ".xueluo-" + Guid.NewGuid().ToString("N") + ".part");
            bool created = false;
            try {
                using (var output = new FileStream(tmp, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
                    created = true;
                    WriteNew(row, old, output);
                }
                File.Move(tmp, dest);
                created = false;
            } finally {
                if (created) File.Delete(tmp);
            }
            return dest;
        }
    }

    static string PickSource(Entry[] rows) {
        string here = AppDomain.CurrentDomain.BaseDirectory;
        try {
            var sizes = new HashSet<long>(rows.Where(r => r.Name.EndsWith(".exe")).Select(r => r.OldSize));
            var files = new DirectoryInfo(here).EnumerateFiles("*.exe").Where(f => sizes.Contains(f.Length)).Take(2).ToArray();
            if (files.Length == 1) return files[0].FullName;
        } catch (IOException) {} catch (UnauthorizedAccessException) {}
        using (var open = new OpenFileDialog()) {
            open.Title = Title + "  ·  请选择旧游戏 EXE 或旧 APK";
            open.Filter = "旧版雪落无声 (*.exe, *.apk)|*.exe;*.apk";
            open.InitialDirectory = here;
            open.RestoreDirectory = true;
            return open.ShowDialog() == DialogResult.OK ? open.FileName : null;
        }
    }

    [STAThread]
    static int Main(string[] args) {
        bool cli = args.Length > 0 && args[0] == "--apply";
        try {
            Entry[] rows = Entries();
            if (cli) {
                if (args.Length != 3) return 2;
                Apply(rows, Path.GetFullPath(args[1]), Path.GetFullPath(args[2]));
                return 0;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string source = args.Length == 1 ? Path.GetFullPath(args[0]) : PickSource(rows);
            if (source == null) return 0;
            string folder = Path.GetDirectoryName(source);
            while (true) {
                try {
                    Cursor.Current = Cursors.WaitCursor;
                    string result = Apply(rows, source, folder);
                    Cursor.Current = Cursors.Default;
                    string next = result.EndsWith(".apk")
                        ? "把新 APK 传到原手机，打开后选择「更新」。请勿卸载旧版。"
                        : "请关闭旧游戏，今后双击新文件，点「继续阅读」。";
                    MessageBox.Show("新版已通过校验，旧文件还在。\n\n" + result + "\n\n" + next, Title,
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return 0;
                } catch (Exception ex) {
                    Cursor.Current = Cursors.Default;
                    if (ex is InvalidDataException || (!(ex is UnauthorizedAccessException) && !(ex is IOException))) throw;
                    using (var picker = new FolderBrowserDialog()) {
                        picker.Description = "无法写入新版。请另选一个有足够空间的文件夹，或取消后再试。";
                        if (picker.ShowDialog() != DialogResult.OK) return 1;
                        folder = picker.SelectedPath;
                    }
                }
            }
        } catch (Exception ex) {
            if (!cli) MessageBox.Show(ex is InvalidDataException ? ex.Message : "升级未完成，旧文件已保留。\n" + ex.Message,
                Title, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return ex is InvalidDataException ? 3 : 1;
        }
    }
}
