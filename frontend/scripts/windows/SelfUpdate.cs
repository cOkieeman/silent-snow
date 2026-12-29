using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

internal sealed partial class Launcher {
    const string UpdateGateName = @"Local\Xueluo.Updater.Active";
    const string UpdateApplyArg = "--xueluo-apply-update";
    const string UpdateModeVar = "XUELUO_UPDATE_MODE";
    const string UpdateTargetVar = "XUELUO_UPDATE_TARGET";
    const string UpdateParentPidVar = "XUELUO_UPDATE_PARENT_PID";
    const string UpdateShaVar = "XUELUO_UPDATE_SHA256";
    const string UpdateSizeVar = "XUELUO_UPDATE_SIZE";
    const string UpdateVersionVar = "XUELUO_UPDATE_VERSION";

    static readonly Regex VerifyPipeNamePattern = new Regex(@"\AXueluo\.Verify\.[0-9a-f]{32}\z");
    static readonly Regex Sha256HexPattern = new Regex(@"\A[0-9a-f]{64}\z");

    static bool IsSelfUpdateInvocation(string[] args) {
        return args != null
            && args.Length == 1
            && String.Equals(args[0], UpdateApplyArg, StringComparison.Ordinal)
            && String.Equals(Environment.GetEnvironmentVariable(UpdateModeVar), "apply", StringComparison.Ordinal);
    }

    static void StripUpdateEnvironment(ProcessStartInfo start) {
        string[] keys = {
            UpdateModeVar,
            UpdateTargetVar,
            UpdateParentPidVar,
            UpdateShaVar,
            UpdateSizeVar,
            UpdateVersionVar,
            VerifyPipeVar,
            "XUELUO_STARTUP_PIPE"
        };
        foreach (string key in keys) {
            if (start.EnvironmentVariables.ContainsKey(key)) {
                start.EnvironmentVariables.Remove(key);
            }
        }
    }

    static void SignalVerifyPipe(string pipeName) {
        if (String.IsNullOrEmpty(pipeName) || !VerifyPipeNamePattern.IsMatch(pipeName)) return;
        try {
            using (var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut)) {
                client.Connect(3000);
            }
        } catch (Exception) {
            // Best-effort health signal back to the staged updater.
        }
    }

    sealed class VerifySignal : IDisposable {
        readonly NamedPipeServerStream pipe;
        readonly IAsyncResult pending;
        public readonly string Name;

        VerifySignal(NamedPipeServerStream server, string name) {
            pipe = server;
            Name = name;
            pending = server.BeginWaitForConnection(null, null);
        }

        public static VerifySignal Create() {
            string name = "Xueluo.Verify." + Guid.NewGuid().ToString("N");
            var server = new NamedPipeServerStream(
                name,
                PipeDirection.InOut,
                1,
                PipeTransmissionMode.Byte,
                PipeOptions.Asynchronous
            );
            return new VerifySignal(server, name);
        }

        public bool WaitForHealthy(Process launcherProcess, int maxWaitMs) {
            int steps = Math.Max(1, maxWaitMs / 100);
            for (int i = 0; i < steps; i++) {
                if (pending.AsyncWaitHandle.WaitOne(100)) {
                    pipe.EndWaitForConnection(pending);
                    return true;
                }
                if (launcherProcess.HasExited) {
                    if (pending.AsyncWaitHandle.WaitOne(250)) {
                        pipe.EndWaitForConnection(pending);
                        return true;
                    }
                    return false;
                }
            }
            return false;
        }

        public void Dispose() {
            pipe.Dispose();
        }
    }

    static bool IsSubPathOf(string parentDir, string candidatePath) {
        if (String.IsNullOrEmpty(parentDir) || String.IsNullOrEmpty(candidatePath)) return false;
        string root = Path.GetFullPath(parentDir).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
            + Path.DirectorySeparatorChar;
        string full = Path.GetFullPath(candidatePath);
        return full.StartsWith(root, StringComparison.OrdinalIgnoreCase);
    }

    static void WaitForProcessExit(int pid, int maxWaitMs) {
        if (pid <= 0) return;
        try {
            using (var proc = Process.GetProcessById(pid)) {
                proc.WaitForExit(maxWaitMs);
            }
        } catch (ArgumentException) {
            // Process already exited.
        } catch (Exception) {
            // Ignore inability to inspect process handle; file replace retries handle lock release.
        }
    }

    static bool VerifyFileDigest(string filePath, long expectedSize, string expectedSha256) {
        var info = new FileInfo(filePath);
        if (!info.Exists || info.Length != expectedSize) return false;
        using (var stream = File.OpenRead(filePath)) {
            return String.Equals(Hash(stream), expectedSha256, StringComparison.Ordinal);
        }
    }

    static void ReplaceWithRetry(string sourcePath, string targetPath, string backupPath, int maxWaitMs) {
        int attempts = Math.Max(1, maxWaitMs / 200);
        Exception lastError = null;
        for (int i = 0; i < attempts; i++) {
            try {
                if (File.Exists(targetPath)) {
                    File.Replace(sourcePath, targetPath, backupPath, true);
                } else {
                    File.Move(sourcePath, targetPath);
                }
                return;
            } catch (Exception ex) {
                lastError = ex;
                Thread.Sleep(200);
            }
        }
        throw lastError ?? new IOException("无法替换目标程序文件");
    }

    static void ArchiveBackupCopy(string backupTempPath, string updatesRoot) {
        if (String.IsNullOrEmpty(backupTempPath) || !File.Exists(backupTempPath)) return;
        try {
            string backupDir = Path.Combine(updatesRoot, "Backup");
            Directory.CreateDirectory(backupDir);
            CheckDirectory(backupDir);
            string destName = "prev-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss") + ".exe";
            string destPath = Path.Combine(backupDir, destName);
            File.Copy(backupTempPath, destPath, true);
            File.Delete(backupTempPath);
            // Retain only the latest previous version backup so disk usage stays bounded.
            foreach (var old in new DirectoryInfo(backupDir).EnumerateFiles("prev-*.exe")
                    .OrderByDescending(f => f.CreationTimeUtc)
                    .Skip(1)) {
                try { old.Delete(); } catch (Exception) { }
            }
        } catch (Exception) {
            // Keeping the backup is best-effort; never fail a completed update.
        }
    }

    static void RestoreBackup(string backupTempPath, string targetPath) {
        if (String.IsNullOrEmpty(backupTempPath) || !File.Exists(backupTempPath)) return;
        string failedTemp = Path.Combine(
            Path.GetDirectoryName(targetPath),
            ".xueluo-failed-" + Guid.NewGuid().ToString("N") + ".tmp"
        );
        try {
            ReplaceWithRetry(backupTempPath, targetPath, failedTemp, 10000);
        } finally {
            try { if (File.Exists(failedTemp)) File.Delete(failedTemp); } catch (Exception) { }
        }
    }

    void RunSelfUpdate() {
        string newTemp = null;
        string backupTemp = null;
        bool replaced = false;
        string targetExe = null;

        try {
            string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if (String.IsNullOrEmpty(local) || !Path.IsPathRooted(local)) throw new IOException();
            string xueluoDir = Path.Combine(local, "Xueluo");
            string updatesRoot = Path.Combine(xueluoDir, "Updates");
            string portableRoot = Path.Combine(xueluoDir, "Portable");
            CheckDirectory(xueluoDir);
            CheckDirectory(updatesRoot);

            string selfPath = Path.GetFullPath(Application.ExecutablePath);
            if (!IsSubPathOf(updatesRoot, selfPath)) throw new UnauthorizedAccessException();

            string rawTarget = Environment.GetEnvironmentVariable(UpdateTargetVar);
            if (String.IsNullOrEmpty(rawTarget) || !Path.IsPathRooted(rawTarget)) throw new ArgumentException();
            targetExe = Path.GetFullPath(rawTarget);
            if (!targetExe.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) throw new ArgumentException();
            if (String.Equals(targetExe, selfPath, StringComparison.OrdinalIgnoreCase)) throw new ArgumentException();
            if (IsSubPathOf(updatesRoot, targetExe) || IsSubPathOf(portableRoot, targetExe)) {
                throw new UnauthorizedAccessException();
            }
            string roaming = Environment.GetEnvironmentVariable("APPDATA");
            if (!String.IsNullOrEmpty(roaming) && IsSubPathOf(Path.Combine(roaming, "xueluo-frontend"), targetExe)) {
                throw new UnauthorizedAccessException();
            }

            string targetDir = Path.GetDirectoryName(targetExe);
            if (String.IsNullOrEmpty(targetDir) || !Directory.Exists(targetDir)) throw new DirectoryNotFoundException();
            CheckDirectory(targetDir);
            if (File.Exists(targetExe)) CheckDirectory(targetExe);

            string expectedSha = Environment.GetEnvironmentVariable(UpdateShaVar);
            long expectedSize;
            if (String.IsNullOrEmpty(expectedSha) || !Sha256HexPattern.IsMatch(expectedSha)
                || !long.TryParse(Environment.GetEnvironmentVariable(UpdateSizeVar), out expectedSize)
                || expectedSize <= 0) {
                throw new InvalidDataException();
            }

            string versionLabel = Environment.GetEnvironmentVariable(UpdateVersionVar);
            Report(String.IsNullOrEmpty(versionLabel) ? "正在校验更新包…" : "正在准备更新到 v" + versionLabel + "…", 15);
            if (!VerifyFileDigest(selfPath, expectedSize, expectedSha)) {
                throw new InvalidDataException();
            }
            ReadManifest();

            int parentPid;
            if (int.TryParse(Environment.GetEnvironmentVariable(UpdateParentPidVar), out parentPid) && parentPid > 0) {
                Report("正在等待旧版程序退出…", 35);
                WaitForProcessExit(parentPid, 15000);
                Thread.Sleep(300);
            }

            Report("正在写入新版本…", 65);
            newTemp = Path.Combine(targetDir, ".xueluo-new-" + Guid.NewGuid().ToString("N") + ".tmp");
            backupTemp = Path.Combine(targetDir, ".xueluo-backup-" + Guid.NewGuid().ToString("N") + ".tmp");
            File.Copy(selfPath, newTemp, true);
            if (!VerifyFileDigest(newTemp, expectedSize, expectedSha)) {
                throw new InvalidDataException();
            }

            Report("正在替换程序并保留旧版备份…", 85);
            ReplaceWithRetry(newTemp, targetExe, backupTemp, 10000);
            replaced = true;
            newTemp = null;

            Report("正在启动新版本并验证…", 100);
            bool healthy = false;
            using (var verify = VerifySignal.Create()) {
                var start = new ProcessStartInfo(targetExe) {
                    UseShellExecute = false,
                    WorkingDirectory = targetDir
                };
                StripUpdateEnvironment(start);
                start.EnvironmentVariables[VerifyPipeVar] = verify.Name;

                BeginInvoke(new Action(Hide));
                using (var launched = Process.Start(start)) {
                    if (launched != null) {
                        healthy = verify.WaitForHealthy(launched, 120000);
                        if (!healthy && !launched.HasExited) {
                            try { launched.Kill(); } catch (Exception) { }
                            try { launched.WaitForExit(3000); } catch (Exception) { }
                        }
                    }
                }
            }

            if (healthy) {
                ArchiveBackupCopy(backupTemp, updatesRoot);
                backupTemp = null;
                BeginInvoke(new Action(Close));
                return;
            }

            // Startup verification failed: roll back cleanly to the preserved previous version.
            BeginInvoke(new Action(delegate {
                Show();
                BringToFront();
            }));
            Report("新版本启动失败，正在回滚旧版本…", 50);
            RestoreBackup(backupTemp, targetExe);
            backupTemp = null;
            Report("已自动回滚到旧版本，正在重新启动…", 100);

            var rollbackStart = new ProcessStartInfo(targetExe) {
                UseShellExecute = false,
                WorkingDirectory = targetDir
            };
            StripUpdateEnvironment(rollbackStart);
            Process.Start(rollbackStart);
            Thread.Sleep(1500);
            Environment.ExitCode = 1;
            BeginInvoke(new Action(Close));
        } catch (Exception) {
            if (replaced && !String.IsNullOrEmpty(backupTemp) && File.Exists(backupTemp) && !String.IsNullOrEmpty(targetExe)) {
                try {
                    RestoreBackup(backupTemp, targetExe);
                    backupTemp = null;
                } catch (Exception) { }
            }
            try { if (!String.IsNullOrEmpty(newTemp) && File.Exists(newTemp)) File.Delete(newTemp); } catch (Exception) { }
            Environment.ExitCode = 1;
            BeginInvoke(new Action(delegate {
                Show();
                Report("更新未能完成，已保留原程序与存档。", 0);
            }));
            Thread.Sleep(1800);
            BeginInvoke(new Action(Close));
        }
    }
}
