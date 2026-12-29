# 雪落无声更新发布

发布账号在本机使用 Windows DPAPI，签名私钥位于当前用户的 %LOCALAPPDATA%\XueluoRelease\stable.dpapi。该文件绑定 Windows 用户凭据，不能仅复制到其他电脑恢复。重装或注销账号前应安排密钥迁移，保留现有密钥。客户端固定使用 deploy/update-public.pem。勿将私钥、私人版本或存档加入发布附件。

先递增 frontend/package.json 与锁文件版本（如 0.9.9+4 对外显示 0.9.9.4），写好 UTF-8 纯文本公告。仓库根目录运行以下命令，只做本地构建、来源核验、签名和生成文件。

    node scripts/local-release-upload.mjs --latest --updates 公告.txt --previous frontend/release/public-0.9.9.3-clean/Xueluo-0.9.9.3-Windows-x64.exe --no-upload

省略 --previous 可只做整包。差分大于等于整包 90% 时自动省略。默认构建 Windows 和 Android，结果位于 frontend/release/updates-版本-随机后缀。只向已确认的正式版本发布，检查包名、版本、APK 签名、公告及隔离存档升级测试。审核通过后将 --no-upload 换为 --skip-build 可从原构建记录重新生成更新文件并创建新的 GitHub Latest Release。使用同一份公告及旧版，勿在两个步骤间重新打包。该命令不会覆盖已有标签。其他平台成品仍须按原流程加入 Release。

客户端从 GitHub 最新正式版查找 xueluo-update.json。后续正式 Release 也要附带清单。预发布、带内置配置和 Android debug 包不进入此通道。没有检查更新功能的旧客户端须先手动安装一次。Windows 差分会重建完整新版 EXE，磁盘要为新旧两版留足空间。程序回退不能代替数据库迁移兼容性测试。

## 带 Key 的内测玩家

过渡版需要私下分发一次。旧客户端没有更新器，不能直接用纯净包覆盖原带 Key 版来迁移线路。Windows 便携版与 Android 正式签名版由内测玩家从应用内确认更新，保留本机内测线路。后续发布沿用上面的纯净签名更新流程。私包与公开包哈希不同，首次一般下载整包，此后 Windows 可匹配差分。Android 仍需系统确认安装。内测线路跟随本机应用数据，换设备或清除应用数据后无法从 GitHub 恢复。更换内置 Key 仍需私下分发新的内测配置或内测包。

带 Key 包只允许本地构建，禁止上传到 GitHub，包括私库。正式包和内测包的原始构建文件同名，请在下一次构建前先将本地内测分发包放入独立私有目录。涉及内测配置的测试只用虚构数据。

## 没有更新器的旧版本

在 Windows 本地使用 `scripts/offline-patch/build.mjs` 的 `buildBridge` 生成独立升级程序。每次只传入同一渠道的文件。旧包 SHA-256 取自当时的归档校验表，新包 SHA-256 取自本轮已验证的构建记录。保存到新的分发目录。内测补丁与内测整包一样，仅限私下分发。发布渠道里的 `.xld` 由客户端读取，不能交给没有更新器的旧版本单独运行。

```js
import { buildBridge } from './scripts/offline-patch/build.mjs';

// 在仓库根目录的本地发布脚本中准备路径与校验值
const result = buildBridge({
  beta: false,
  version: newVersion,
  output: unusedExePath,
  inputs: [
    { from: oldVersion, source: oldExe, sha: oldExeHash, target: newExe, targetSha: newExeHash },
    { from: oldVersion, source: oldApk, sha: oldApkHash, target: newApk, targetSha: newApkHash }
  ]
});
```

可继续添加其他旧版本，每个平台必须指向同一份新包。用临时目录运行 `补丁.exe --apply 旧文件 输出目录`，逐项比对新旧文件的 SHA-256，再测试跨渠道拒绝、目标重名和重复执行。成品 ZIP 只放升级程序与玩家说明。安卓用户也可直接使用对应签名的完整 APK 覆盖安装。
