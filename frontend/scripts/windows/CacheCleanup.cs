using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal sealed partial class Launcher {
    // The renderer acknowledges a successful boot by connecting once. It
    // never supplies paths or instructions to the launcher.
    sealed class StartupSignal : IDisposable {
        const string Variable = "XUELUO_STARTUP_PIPE";
        readonly NamedPipeServerStream pipe;
        readonly IAsyncResult pending;

        StartupSignal(NamedPipeServerStream server) {
            pipe = server;
            pending = server.BeginWaitForConnection(null, null);
        }

        public static StartupSignal Create(ProcessStartInfo start) {
            NamedPipeServerStream server = null;
            try {
                string name = "Xueluo.Boot." + Guid.NewGuid().ToString("N");
                server = new NamedPipeServerStream(name, PipeDirection.InOut, 1,
                    PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                var signal = new StartupSignal(server);
                start.EnvironmentVariables[Variable] = name;
                return signal;
            } catch (Exception) {
                if (server != null) server.Dispose();
                return null;
            }
        }

        public bool WaitForReady(Process app) {
            for (int n = 0; n < 300; n++) {
                if (pending.AsyncWaitHandle.WaitOne(100)) {
                    pipe.EndWaitForConnection(pending);
                    return true;
                }
                if (app.HasExited) break;
            }
            return false;
        }

        public void Dispose() { pipe.Dispose(); }
    }

    static readonly Regex CacheName = new Regex(
        @"\A(v[0-9]+(?:\.[0-9]+){2,3}-([0-9a-f]{24}))-[0-9a-f]{32}\z");

    void CollectOldCaches(string current) {
        var parent = Directory.GetParent(current);
        CheckDirectory(parent.Parent.FullName);
        CheckDirectory(parent.FullName);
        foreach (var candidate in parent.GetDirectories()) {
            var match = CacheName.Match(candidate.Name);
            if (!match.Success || String.Equals(current, candidate.FullName, StringComparison.OrdinalIgnoreCase))
                continue;
            string other = match.Groups[1].Value;
            try {
                // The UI thread already holds our own build's mutex. For a
                // different build, never compete with a launcher still unpacking.
                using (var gate = other == build ? null : new Mutex(false, GatePrefix + other)) {
                    if (gate != null) {
                        try { if (!gate.WaitOne(0)) continue; } catch (AbandonedMutexException) { }
                    }
                    try { RemoveOwnedCache(candidate, match.Groups[2].Value); }
                    finally { if (gate != null) gate.ReleaseMutex(); }
                }
            } catch (Exception) { /* Busy or inaccessible: retry on a later boot. */ }
        }
    }

    // 0.9.9 and 0.9.9.1 did not persist the inventory. Recreate exactly the
    // sorted UTF-8 inventory used by build-launcher.cjs, excluding the marker.
    static byte[] LegacyInventory(string root, List<string> names) {
        var rows = new List<string>();
        foreach (string name in names.OrderBy(s => s, StringComparer.Ordinal)) {
            if (name == Ready) continue;
            using (var input = File.OpenRead(Path.Combine(root, name))) {
                rows.Add(Hash(input) + "\t" + input.Length + "\t" + name.Replace('\\', '/'));
            }
        }
        return Encoding.UTF8.GetBytes(String.Join("\n", rows));
    }

    static void RemoveOwnedCache(DirectoryInfo dir, string fingerprint) {
        string root = dir.FullName;
        var folders = new List<string> { root };
        var names = new List<string>();
        // Inspect the whole tree before removing anything. Skip junctions
        // and recognizable user data even inside a correctly named cache.
        for (int i = 0; i < folders.Count; i++) {
            CheckDirectory(folders[i]);
            foreach (string file in Directory.EnumerateFileSystemEntries(folders[i])) {
                var flags = File.GetAttributes(file);
                if ((flags & (FileAttributes.ReparsePoint | FileAttributes.ReadOnly)) != 0) return;
                string name = file.Substring(root.Length + 1);
                if ((flags & FileAttributes.Directory) != 0) {
                    if (Regex.IsMatch(Path.GetFileName(file), @"^(xueluo-data|\.local-data|User Data|saves)$",
                            RegexOptions.IgnoreCase)) return;
                    folders.Add(file);
                } else {
                    if (Regex.IsMatch(name, @"\.(sqlite3?|db)(-wal|-shm|-journal)?$|(^|\\)secrets[^\\]*\.json$",
                            RegexOptions.IgnoreCase)) return;
                    names.Add(name);
                }
            }
        }
        bool recorded = names.Contains(Inventory);
        if (!recorded && (!names.Contains(Ready) || !names.Contains(Game))) return;
        if (names.Contains(Ready) && new FileInfo(Path.Combine(root, Ready)).Length != 0) return;
        // Exclusive write access also fails for a running Windows executable,
        // including old versions which have already released their mutex.
        foreach (string name in names.OrderBy(s => s == Game ? 0 : 1)) {
            using (File.Open(Path.Combine(root, name), FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { }
        }
        byte[] manifest = recorded ? File.ReadAllBytes(Path.Combine(root, Inventory)) : LegacyInventory(root, names);
        using (var stream = new MemoryStream(manifest))
            if (!Hash(stream).StartsWith(fingerprint, StringComparison.Ordinal)) return;

        var known = new HashSet<string>(StringComparer.Ordinal);
        foreach (var line in Encoding.UTF8.GetString(manifest).Split('\n')) {
            var fields = line.Split('\t');
            if (fields.Length != 3) return;
            known.Add(fields[2].Replace('/', '\\'));
        }
        if (!known.Contains(Game) || !known.Contains(@"resources\app\package.json")) return;
        if (names.Any(s => s != Inventory && s != Ready && !known.Contains(s))) return;
        foreach (var folder in folders.Skip(1)) {
            var prefix = folder.Substring(root.Length + 1) + "\\";
            if (!known.Any(s => s.StartsWith(prefix, StringComparison.Ordinal))) return;
        }

        // Never recursively delete a directory. Remove the executable first
        // so a new process cannot start inside a partially removed tree.
        // Keep the inventory until last so interrupted cleanup can be retried.
        foreach (var name in names.Where(s => s != Inventory).OrderBy(s => s == Game ? 0 : 1)) {
            var file = Path.Combine(root, name);
            // Inventory hashing on older builds may have taken a while.
            // Recheck the path before unlinking, using only enumerated names.
            for (var folder = Path.GetDirectoryName(file); ; folder = Path.GetDirectoryName(folder)) {
                CheckDirectory(folder);
                if (folder == root) break;
            }
            File.Delete(file);
        }
        for (int i = folders.Count - 1; i > 0; i--) Directory.Delete(folders[i], false);
        CheckDirectory(root);
        if (recorded) File.Delete(Path.Combine(root, Inventory));
        Directory.Delete(root, false);
    }
}
