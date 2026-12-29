using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("雪落无声")]
[assembly: AssemblyProduct("哀鸿 · 雪落无声")]

internal sealed partial class Launcher : Form {
    const string Game = "雪落无声.exe";
    const string Ready = ".xueluo-ready";
    const string Inventory = ".xueluo-files";
    const string GatePrefix = @"Local\Xueluo.Portable.";
    const string PortableExeVar = "XUELUO_PORTABLE_EXE";
    const string VerifyPipeVar = "XUELUO_VERIFY_PIPE";
    static readonly Assembly Self = Assembly.GetExecutingAssembly();
    readonly Label caption = new Label();
    readonly Panel fill = new Panel();
    readonly Dictionary<string, string> hashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    long total;
    string build;
    int progress = -1;
    string lastText;

    Launcher() {
        Text = "哀鸿 · 雪落无声";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        ControlBox = false;
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96, 96);
        ClientSize = new Size(406, 154);
        BackColor = Color.FromArgb(245, 241, 232);
        ForeColor = Color.FromArgb(29, 42, 34);
        Font = new Font("Microsoft YaHei UI", 10);
        Controls.Add(new Label { Text = "雪 落 无 声", Font = new Font("SimSun", 18, FontStyle.Bold),
            TextAlign = ContentAlignment.MiddleCenter, Bounds = new Rectangle(0, 22, 406, 44) });
        caption.TextAlign = ContentAlignment.MiddleCenter;
        caption.Bounds = new Rectangle(0, 73, 406, 30);
        caption.Text = "正在准备游戏…";
        Controls.Add(caption);
        var track = new Panel { BackColor = Color.FromArgb(222, 215, 202), Bounds = new Rectangle(42, 117, 322, 4) };
        fill.BackColor = Color.FromArgb(151, 63, 36);
        fill.Width = 0;
        fill.Height = 4;
        track.Controls.Add(fill);
        Controls.Add(track);
    }

    void Report(string text, int percent) {
        if (percent == progress && text == lastText) return;
        progress = percent;
        lastText = text;
        BeginInvoke(new Action(delegate {
            caption.Text = text;
            fill.Width = fill.Parent.Width * percent / 100;
        }));
    }

    static string Hash(Stream stream) {
        using (var sha = new SHA256Cng())
            return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }

    void ReadManifest() {
        using (var input = Self.GetManifestResourceStream("files")) {
            build = "v" + Application.ProductVersion + "-" + Hash(input).Substring(0, 24);
            input.Position = 0;
            using (var reader = new StreamReader(input, Encoding.UTF8)) {
                string line;
                while ((line = reader.ReadLine()) != null) {
                    var f = line.Split('\t');
                    var name = f[2].Replace('/', '\\');
                    if (name.Contains(":") || name.Split('\\').Any(x => x == "" || x == "." || x == ".."))
                        throw new InvalidDataException();
                    hashes.Add(name, f[0]);
                    total += long.Parse(f[1]);
                }
            }
        }
        if (!hashes.ContainsKey(Game) || total <= 0) throw new InvalidDataException();
    }

    static void CheckDirectory(string dir) {
        if ((File.GetAttributes(dir) & FileAttributes.ReparsePoint) != 0) throw new IOException();
    }

    bool Valid(string root) {
        if (!Directory.Exists(root)) return false;
        var pending = new Stack<string>();
        pending.Push(root);
        int count = 0;
        long bytes = 0;
        while (pending.Count > 0) {
            var folder = pending.Pop();
            CheckDirectory(folder);
            foreach (var file in Directory.EnumerateFileSystemEntries(folder)) {
                var flags = File.GetAttributes(file);
                if ((flags & FileAttributes.ReparsePoint) != 0) return false;
                if (file == Path.Combine(root, Ready) || file == Path.Combine(root, Inventory)) continue;
                if ((flags & FileAttributes.Directory) != 0) { pending.Push(file); continue; }
                string expected;
                if (!hashes.TryGetValue(file.Substring(root.Length + 1), out expected)) return false;
                using (var input = File.OpenRead(file)) {
                    if (Hash(input) != expected) return false;
                    bytes += input.Length;
                }
                Report("正在检查游戏文件…", (int)(bytes * 90 / total));
                count++;
            }
        }
        return count == hashes.Count;
    }

    void Extract(string destination, bool repairing) {
        long written = 0;
        var done = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var buf = new byte[131072];
        using (var stream = Self.GetManifestResourceStream("app"))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read, false, Encoding.UTF8)) {
            foreach (var entry in zip.Entries) {
                if (entry.Name.Length == 0) continue;
                var name = entry.FullName.Replace('/', '\\');
                if (!hashes.ContainsKey(name) || !done.Add(name)) throw new InvalidDataException();
                var file = Path.Combine(destination, name);
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                using (var input = entry.Open())
                using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None)) {
                    int n;
                    while ((n = input.Read(buf, 0, buf.Length)) != 0) {
                        output.Write(buf, 0, n);
                        written += n;
                        int pct = (int)(written * 100 / total);
                        Report((repairing ? "正在修复游戏文件" : "首次启动，正在解压") + "   " + pct + "%", pct);
                    }
                    output.Position = 0;
                    if (Hash(output) != hashes[name]) throw new InvalidDataException();
                }
            }
        }
        if (done.Count != hashes.Count || written != total) throw new InvalidDataException();
    }

    string Prepare() {
        string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        if (String.IsNullOrEmpty(local) || !Path.IsPathRooted(local)) throw new IOException();
        string parent = Path.Combine(local, "Xueluo");
        Directory.CreateDirectory(parent);
        CheckDirectory(parent);
        string root = Path.Combine(parent, "Portable");
        Directory.CreateDirectory(root);
        CheckDirectory(root);
        // Windows can keep an extracted file open even after our handle is
        // closed. Publish with a final marker instead of renaming the tree.
        // An interrupted build is never runnable. Verify even marked entries.
        bool existing = false;
        foreach (var dir in new DirectoryInfo(root).EnumerateDirectories(build + "-*")
                .OrderByDescending(d => d.CreationTimeUtc)) {
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0) continue;
            existing = true;
            if (File.Exists(Path.Combine(dir.FullName, Ready)) && Valid(dir.FullName)) return dir.FullName;
        }
        string staging = Path.Combine(root, build + "-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(staging);
        // Record ownership before extraction, even if the app never gets to Ready.
        using (var input = Self.GetManifestResourceStream("files"))
        using (var output = new FileStream(Path.Combine(staging, Inventory), FileMode.CreateNew))
            input.CopyTo(output);
        Extract(staging, existing);
        using (File.Create(Path.Combine(staging, Ready))) { }
        return staging;
    }

    // Quote only user arguments, without reparsing or invoking a command shell.
    static string Quote(string value) {
        var b = new StringBuilder("\"");
        int slashes = 0;
        foreach (char ch in value) {
            if (ch == '\\') { slashes++; continue; }
            b.Append('\\', ch == '"' ? slashes * 2 + 1 : slashes);
            b.Append(ch);
            slashes = 0;
        }
        return b.Append('\\', slashes * 2).Append('"').ToString();
    }

    void Launch(string[] args) {
        string error = null;
        string verifyPipe = Environment.GetEnvironmentVariable(VerifyPipeVar);
        bool verifyMode = !String.IsNullOrEmpty(verifyPipe);
        bool verifyFailed = false;
        try {
            var dir = Prepare();
            Report("正在打开雪落无声…", 100);
            var start = new ProcessStartInfo(Path.Combine(dir, Game), string.Join(" ", args.Select(Quote))) {
                UseShellExecute = false, WorkingDirectory = dir
            };
            StripUpdateEnvironment(start);
            start.EnvironmentVariables[PortableExeVar] = Path.GetFullPath(Application.ExecutablePath);
            using (var signal = StartupSignal.Create(start))
            using (var app = Process.Start(start)) {
                for (int n = 0; n < 150 && !app.WaitForExit(100); n++) {
                    app.Refresh();
                    if (app.MainWindowHandle != IntPtr.Zero) break;
                }
                BeginInvoke(new Action(Hide));
                // A visible window may still be opening SQLite. Only collect after
                // this specific child has loaded its session and rendered the UI.
                if (signal != null) {
                    try {
                        if (signal.WaitForReady(app)) {
                            if (verifyMode) SignalVerifyPipe(verifyPipe);
                            CollectOldCaches(dir);
                        } else if (verifyMode) {
                            verifyFailed = true;
                        }
                    } catch (Exception) {
                        if (verifyMode) verifyFailed = true;
                        /* Maintenance must never fail the game. */
                    }
                } else if (verifyMode) {
                    verifyFailed = true;
                }
            }
        } catch (InvalidDataException) {
            error = "游戏文件校验失败，请重新获取完整的程序包。";
        } catch (Exception) {
            error = "无法启动游戏。请关闭已打开的游戏，检查本地磁盘空间和写入权限后重试。";
        }
        BeginInvoke(new Action(delegate {
            if (error != null || verifyFailed) {
                Environment.ExitCode = 1;
                if (!verifyMode && error != null) {
                    MessageBox.Show(this, error + "\n本次启动没有清理你的存档。", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            Close();
        }));
    }

    [STAThread]
    static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var form = new Launcher()) {
            if (IsSelfUpdateInvocation(args)) {
                using (var updateGate = new Mutex(false, UpdateGateName)) {
                    try { if (!updateGate.WaitOne(0)) return; } catch (AbandonedMutexException) { }
                    try {
                        form.Shown += delegate { ThreadPool.QueueUserWorkItem(_ => form.RunSelfUpdate()); };
                        Application.Run(form);
                    } finally { updateGate.ReleaseMutex(); }
                }
                return;
            }
            try { form.ReadManifest(); }
            catch (Exception) {
                if (String.IsNullOrEmpty(Environment.GetEnvironmentVariable(VerifyPipeVar))) {
                    MessageBox.Show("无法读取文件清单，请重新获取完整的程序包。", form.Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                Environment.ExitCode = 1;
                return;
            }
            using (var gate = new Mutex(false, GatePrefix + form.build)) {
                try { if (!gate.WaitOne(0)) return; } catch (AbandonedMutexException) { }
                try {
                    form.Shown += delegate { ThreadPool.QueueUserWorkItem(_ => form.Launch(args)); };
                    Application.Run(form);
                } finally { gate.ReleaseMutex(); }
            }
        }
    }
}
