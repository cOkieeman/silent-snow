import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { formatDownloadBytes } from '../../shared/updateProtocol.mjs';
import { IconClose, IconDownload, IconRefresh } from '../design/icons';
import { backdropVariants, dialogVariants, useRestoreFocus } from '../design/motion';
import type { AppUpdaterController } from '../platform/appUpdater';
import './update.css';

interface UpdateDialogProps {
  updater: AppUpdaterController;
}

export function UpdateDialog({ updater }: UpdateDialogProps) {
  const { state, dialogOpen, dismissDialog, startOrApplyUpdate, cancelDownload, openOfficialRelease, openAndroidInstallSettings } =
    updater;
  const { handleCloseAutoFocus } = useRestoreFocus(dialogOpen);
  const available = state.available;

  const isBusy =
    state.status === 'downloading' ||
    state.status === 'patching' ||
    state.status === 'verifying' ||
    state.status === 'applying';
  const isDownloading = state.status === 'downloading';
  const isPatching = state.status === 'patching';
  const isVerifying = state.status === 'verifying';
  const isApplying = state.status === 'applying';
  const isPermissionRequired = state.status === 'permission_required';
  const isReadyToApply = state.status === 'ready_to_apply';
  const isError = state.status === 'error';
  const isOpenReleaseOnly = available?.mode === 'open_release';
  const isDeltaStrategy = available?.strategy === 'delta';

  const progressPct = state.progress?.percent ?? 0;

  let stageCaption = '';
  if (isDownloading) {
    const received = state.progress ? formatDownloadBytes(state.progress.bytesReceived) : '0 B';
    const total = state.progress ? formatDownloadBytes(state.progress.totalBytes) : '';
    const pkgLabel = isDeltaStrategy ? '增量更新包' : '更新包';
    stageCaption = total ? `正在下载${pkgLabel} · ${received} / ${total}` : `正在下载${pkgLabel}…`;
  } else if (isPatching) {
    stageCaption = '正在应用增量补丁并重建安装包…';
  } else if (isVerifying) {
    stageCaption = '正在校验数字签名与文件完整性…';
  } else if (isApplying) {
    stageCaption = '校验通过，正在退出并替换新版本，本地存档不会受影响…';
  } else if (isReadyToApply) {
    stageCaption =
      state.platform === 'android'
        ? '安装包已通过校验，请在系统界面确认安装。'
        : '更新包已通过校验，点击下方按钮立即重启更新。';
  }

  const sizeLabel =
    available?.downloadSize && available.downloadSize > 0
      ? isDeltaStrategy && available.fullSize && available.fullSize > available.downloadSize
        ? `增量更新 · 下载量 ${formatDownloadBytes(available.downloadSize)}（原整包 ${formatDownloadBytes(available.fullSize)}）`
        : `下载量 · ${formatDownloadBytes(available.downloadSize)}`
      : state.platform === 'mac'
        ? 'macOS 暂通过官方发布页下载新版'
        : '前往官方发布页获取完整安装包';

  const primaryLabel = isOpenReleaseOnly
    ? '前往官方发布页'
    : isPermissionRequired
      ? '去开启安装权限'
      : isReadyToApply
        ? state.platform === 'android'
          ? '继续安装'
          : '立即重启更新'
        : isError
          ? '重试更新'
          : '立即更新';

  return (
    <Dialog.Root
      open={dialogOpen && Boolean(available)}
      onOpenChange={(next) => {
        if (!next) dismissDialog();
      }}
    >
      <AnimatePresence>
        {dialogOpen && available && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div
                className="xueluo-dialog-overlay"
                variants={backdropVariants}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                <Dialog.Content
                  asChild
                  forceMount
                  aria-describedby={undefined}
                  onCloseAutoFocus={handleCloseAutoFocus}
                  onPointerDownOutside={(e) => {
                    if (isBusy) e.preventDefault();
                  }}
                  onEscapeKeyDown={(e) => {
                    if (isBusy) e.preventDefault();
                  }}
                >
                  <motion.div
                    className="xueluo-dialog-content xueluo-update-dialog"
                    variants={dialogVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="xueluo-update-head">
                      <div className="xueluo-update-title-row">
                        <span className="cinnabar-seal-mark" style={{ width: 24, height: 24, fontSize: 10 }}>
                          <span>新</span>
                        </span>
                        <div>
                          <Dialog.Title className="xueluo-dialog-title">发现新版本</Dialog.Title>
                          <div className="xueluo-update-version-row tabular">
                            <span>v{state.currentVersion}</span>
                            <span className="xueluo-update-arrow" aria-hidden="true">
                              →
                            </span>
                            <strong className="xueluo-update-new-ver">v{available.version}</strong>
                          </div>
                        </div>
                      </div>

                      {!isBusy && (
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={dismissDialog}
                          aria-label="稍后提醒"
                        >
                          <IconClose size={17} />
                        </button>
                      )}
                    </div>

                    <div className="xueluo-update-meta-strip tabular">
                      <span>{sizeLabel}</span>
                      {state.platform === 'win' && !isOpenReleaseOnly && (
                        <span>自动保留旧版 · 存档安全</span>
                      )}
                      {state.platform === 'android' && !isOpenReleaseOnly && (
                        <span>校验签名后由系统确认安装</span>
                      )}
                    </div>

                    {state.betaPresetMode === 'preserve_on_update' && (
                      <p className="xueluo-update-notice" role="note">
                        更新前将使用系统安全存储在本机加密保留你的内测线路，升级至官方新版后可继续使用，不会覆盖自定义 API 或本地存档。
                      </p>
                    )}

                    {state.betaPresetMode === 'already_preserved' && (
                      <p className="xueluo-update-notice" role="note">
                        本机已加密保留内测线路，继续升级新版后仍可正常使用，不会影响自定义 API 或本地存档。
                      </p>
                    )}

                    {state.betaPresetMode === 'mac_unsupported' && (
                      <p className="xueluo-dialog-error" role="alert">
                        当前为 macOS 内测带 Key 版本，暂无法自动保留内置线路。请勿直接用官方纯净版覆盖现有应用，否则将失去内置体验线路。
                      </p>
                    )}

                    <div className="xueluo-update-notes-label">更新公告</div>
                    <div className="xueluo-update-notes mac-scroll" role="region" aria-label="更新公告">
                      {available.notes}
                    </div>

                    {state.notice && (
                      <p className="xueluo-update-notice" role="status">
                        {state.notice}
                      </p>
                    )}

                    {(isDownloading || isPatching || isVerifying || isApplying || isReadyToApply) && (
                      <div className="xueluo-update-progress-wrap" role="status" aria-live="polite">
                        <div className="xueluo-update-progress-head">
                          <span>{stageCaption}</span>
                          <span className="tabular">{progressPct}%</span>
                        </div>
                        <div className="xueluo-update-progress-track" aria-hidden="true">
                          <div
                            className={`xueluo-update-progress-fill ${isVerifying || isApplying ? 'is-indeterminate' : ''}`}
                            style={{ width: `${Math.max(4, progressPct)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {(isError || isPermissionRequired) && state.error && (
                      <p className="xueluo-dialog-error" role="alert">
                        {state.error}
                      </p>
                    )}

                    <div className="xueluo-dialog-actions xueluo-update-actions">
                      {isDownloading || isPatching ? (
                        <button
                          type="button"
                          className="btn btn-subtle"
                          onClick={() => void cancelDownload()}
                        >
                          取消更新
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-subtle"
                          disabled={isBusy}
                          onClick={dismissDialog}
                        >
                          稍后
                        </button>
                      )}

                      {isError && !isOpenReleaseOnly && (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => void openOfficialRelease()}
                        >
                          官方发布页
                        </button>
                      )}

                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={isBusy}
                        onClick={() => {
                          if (isPermissionRequired) {
                            openAndroidInstallSettings();
                          } else {
                            void startOrApplyUpdate();
                          }
                        }}
                      >
                        {isBusy ? (
                          <IconRefresh size={14} className="xueluo-spin" />
                        ) : (
                          <IconDownload size={14} />
                        )}
                        <span>
                          {isDownloading
                            ? `下载中 ${progressPct}%`
                            : isPatching
                              ? `合并中 ${progressPct}%`
                              : isVerifying
                                ? '校验中…'
                                : isApplying
                                  ? '正在重启更新…'
                                  : primaryLabel}
                        </span>
                      </button>
                    </div>
                  </motion.div>
                </Dialog.Content>
              </motion.div>
            </Dialog.Overlay>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}
