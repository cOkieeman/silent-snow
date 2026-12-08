import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useState } from 'react';
import type { WriterCheckpointId } from '../contracts/public';
import { IconClose } from '../design/icons';
import {
  backdropVariants,
  dialogVariants,
  pillPopVariants,
  sheetUpVariants,
  useRestoreFocus
} from '../design/motion';
import type { StoryOverrideStatus } from '../platform/desktopWindow';
import {
  fetchStoryOverrideStatus,
  subscribeStoryOverrideChanged,
  WRITER_CHECKPOINT_PRESETS
} from '../platform/writerWorkbench';
import type { GameSessionController } from '../session/useGameSession';
import {
  WriterPromptViewport,
  type WriterLastEditedHint,
  type WriterViewportTab
} from './WriterPromptViewport';

interface WriterPlayBarProps {
  session: GameSessionController;
  mode: 'desktop' | 'mobile';
  mobileMenuOpen?: boolean;
  onMobileMenuOpenChange?: (open: boolean) => void;
  promptViewportOpen?: boolean;
  onPromptViewportOpenChange?: (open: boolean) => void;
  promptViewportTab?: WriterViewportTab;
  onPromptViewportTabChange?: (tab: WriterViewportTab) => void;
  onLastEditedHintChange?: (hint: WriterLastEditedHint | null) => void;
  renderViewportInline?: boolean;
}

/**
 * Clean 5-button in-play Writer Ribbon:
 * [ 常驻内容 ] [ 原文世界书 ] [ 尾部强提醒 ] [ 跳转测试 ] [ Prompt 视窗 ]
 * Clicking any edit button opens the side-by-side Writer Studio directly to that tab
 * so writers can view dialogue & edit manuscripts simultaneously without blocking modals.
 */
export function WriterPlayBar({
  session,
  mode,
  mobileMenuOpen = false,
  onMobileMenuOpenChange,
  promptViewportOpen: controlledPromptOpen,
  onPromptViewportOpenChange,
  promptViewportTab: controlledTab,
  onPromptViewportTabChange,
  onLastEditedHintChange,
  renderViewportInline = true
}: WriterPlayBarProps) {
  const [status, setStatus] = useState<StoryOverrideStatus | null>(null);
  const [reloadBanner, setReloadBanner] = useState<{
    message: string;
    hasError: boolean;
  } | null>(null);
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);
  const [internalPromptOpen, setInternalPromptOpen] = useState(false);
  const [internalTab, setInternalTab] = useState<WriterViewportTab>('live');
  const [lastEditedHint, setLastEditedHintState] = useState<WriterLastEditedHint | null>(null);

  const promptViewportOpen = controlledPromptOpen ?? internalPromptOpen;
  const setPromptViewportOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(promptViewportOpen) : next;
      if (onPromptViewportOpenChange) onPromptViewportOpenChange(resolved);
      else setInternalPromptOpen(resolved);
    },
    [onPromptViewportOpenChange, promptViewportOpen]
  );

  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = useCallback(
    (tab: WriterViewportTab) => {
      if (onPromptViewportTabChange) onPromptViewportTabChange(tab);
      else setInternalTab(tab);
    },
    [onPromptViewportTabChange]
  );

  const setLastEditedHint = useCallback(
    (hint: WriterLastEditedHint | null) => {
      setLastEditedHintState(hint);
      onLastEditedHintChange?.(hint);
    },
    [onLastEditedHintChange]
  );

  const { handleCloseAutoFocus: handleModalCloseFocus } = useRestoreFocus(checkpointsOpen);
  const { handleCloseAutoFocus: handleSheetCloseFocus } = useRestoreFocus(mobileMenuOpen);

  useEffect(() => {
    void fetchStoryOverrideStatus().then(setStatus);
    return subscribeStoryOverrideChanged((payload) => {
      setStatus(payload.status);
      if (payload.status.health.ok) {
        const fileNote = payload.filename ? `「${payload.filename}」` : '文稿';
        setReloadBanner({
          message: `${fileNote}已保存并生效`,
          hasError: false
        });
      } else {
        const firstMissing = payload.status.health.missingAnchors[0];
        setReloadBanner({
          message: `文稿已保存，但缺少必要标记「${firstMissing?.target ?? ''}」`,
          hasError: true
        });
      }
    });
  }, []);

  const openStudioTab = (tab: WriterViewportTab) => {
    onMobileMenuOpenChange?.(false);
    if (promptViewportOpen && activeTab === tab) {
      setPromptViewportOpen(false);
      return;
    }
    setActiveTab(tab);
    setPromptViewportOpen(true);
  };

  const handleJumpCheckpoint = async (id: WriterCheckpointId) => {
    setCheckpointsOpen(false);
    onMobileMenuOpenChange?.(false);
    await session.startNewCampaign({ opening_mode: 'skip_intro', writer_checkpoint_id: id });
  };

  const canRegenerate =
    Boolean(session.snapshot) &&
    !session.busy &&
    Boolean(session.snapshot?.allowed_commands.includes('regenerate_latest'));

  const acts = Array.from(new Set(WRITER_CHECKPOINT_PRESETS.map((p) => p.act)));

  return (
    <>
      {/* Desktop Clean 5-Button Writer Ribbon */}
      {mode === 'desktop' && (
        <div className="writer-play-bar" role="region" aria-label="编剧快捷栏">
          <span
            className={`writer-status-pill ${status?.active ? 'is-custom' : ''}`}
            title={status?.active ? '当前正在使用已修改的文稿' : '当前使用官方原稿'}
          >
            {status?.active ? '已修改生效' : '官方原稿'}
          </span>

          <button
            type="button"
            className={`writer-bar-btn ${promptViewportOpen && activeTab === 'permanent' ? 'is-active' : ''}`}
            onClick={() => openStudioTab('permanent')}
          >
            <i className="prompt-vp-swatch is-purple" />
            <span>常驻内容</span>
          </button>

          <button
            type="button"
            className={`writer-bar-btn ${promptViewportOpen && activeTab === 'worldbook' ? 'is-active' : ''}`}
            onClick={() => openStudioTab('worldbook')}
          >
            <i className="prompt-vp-swatch is-cyan" />
            <span>原文世界书</span>
          </button>

          <button
            type="button"
            className={`writer-bar-btn ${promptViewportOpen && activeTab === 'tail' ? 'is-active' : ''}`}
            onClick={() => openStudioTab('tail')}
          >
            <i className="prompt-vp-swatch is-emerald" />
            <span>尾部强提醒</span>
          </button>

          <button
            type="button"
            className="writer-bar-btn"
            disabled={session.busy}
            onClick={() => setCheckpointsOpen(true)}
          >
            <span>跳转测试</span>
          </button>

          <button
            type="button"
            className={`writer-bar-btn ${promptViewportOpen && activeTab === 'live' ? 'is-active' : ''}`}
            disabled={!session.snapshot}
            onClick={() => openStudioTab('live')}
          >
            <span>{promptViewportOpen && activeTab === 'live' ? '收起视窗' : 'Prompt 视窗'}</span>
          </button>
        </div>
      )}

      {/* Save-applied quick Regenerate banner */}
      <AnimatePresence>
        {reloadBanner && (
          <motion.div
            className={`writer-reload-banner ${reloadBanner.hasError ? 'is-error' : ''} is-${mode}`}
            variants={pillPopVariants}
            initial="hidden"
            animate="visible"
            exit="exit"
            role="status"
          >
            <span className="writer-reload-msg">{reloadBanner.message}</span>
            <div className="writer-reload-actions">
              {!reloadBanner.hasError && canRegenerate && (
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ minHeight: 28, padding: '0 10px', fontSize: 12 }}
                  onClick={() => {
                    setReloadBanner(null);
                    void session.dispatchCommand('regenerate_latest');
                  }}
                >
                  立刻重Roll
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭提示"
                onClick={() => setReloadBanner(null)}
              >
                <IconClose size={14} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Mobile Writer Action Sheet */}
      {mode === 'mobile' && (
        <Dialog.Root
          open={mobileMenuOpen}
          onOpenChange={(open) => onMobileMenuOpenChange?.(open)}
        >
          <AnimatePresence>
            {mobileMenuOpen && (
              <Dialog.Portal forceMount>
                <Dialog.Overlay asChild forceMount>
                  <motion.div
                    className="xueluo-dialog-overlay"
                    style={{ alignItems: 'flex-end', padding: 0 }}
                    variants={backdropVariants}
                    initial="hidden"
                    animate="visible"
                    exit="exit"
                  >
                    <Dialog.Content
                      asChild
                      forceMount
                      onCloseAutoFocus={handleSheetCloseFocus}
                      aria-describedby={undefined}
                    >
                      <motion.div
                        className="writer-mobile-sheet"
                        variants={sheetUpVariants}
                        initial="hidden"
                        animate="visible"
                        exit="exit"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="writer-mobile-sheet-handle" aria-hidden="true" />
                        <div className="writer-mobile-sheet-head">
                          <Dialog.Title className="xueluo-dialog-title">编剧工作台</Dialog.Title>
                          <Dialog.Close asChild>
                            <button type="button" className="icon-btn" aria-label="关闭">
                              <IconClose size={18} />
                            </button>
                          </Dialog.Close>
                        </div>

                        <div className="writer-mobile-actions">
                          <button
                            type="button"
                            className="writer-mobile-item"
                            onClick={() => openStudioTab('permanent')}
                          >
                            <span className="writer-mobile-item-title">
                              <i className="prompt-vp-swatch is-purple" />
                              <span>常驻内容（主持 / 人物）</span>
                            </span>
                            <span className="writer-mobile-item-desc">
                              每轮必读，选章节修改后即时生效
                            </span>
                          </button>

                          <button
                            type="button"
                            className="writer-mobile-item"
                            onClick={() => openStudioTab('worldbook')}
                          >
                            <span className="writer-mobile-item-title">
                              <i className="prompt-vp-swatch is-cyan" />
                              <span>原文世界书（关键词命中）</span>
                            </span>
                            <span className="writer-mobile-item-desc">
                              管理预拆原文词条与触发关键词
                            </span>
                          </button>

                          <button
                            type="button"
                            className="writer-mobile-item"
                            onClick={() => openStudioTab('tail')}
                          >
                            <span className="writer-mobile-item-title">
                              <i className="prompt-vp-swatch is-emerald" />
                              <span>尾部强提醒（全局 + W01–W11）</span>
                            </span>
                            <span className="writer-mobile-item-desc">
                              紧贴玩家输入前，按阶段调语气与禁套话
                            </span>
                          </button>

                          <button
                            type="button"
                            className="writer-mobile-item"
                            onClick={() => {
                              onMobileMenuOpenChange?.(false);
                              setCheckpointsOpen(true);
                            }}
                          >
                            <span className="writer-mobile-item-title">
                              <i className="prompt-vp-swatch is-amber" />
                              <span>跳转测试（W01–W11）</span>
                            </span>
                            <span className="writer-mobile-item-desc">
                              一键直达任意关键剧情节点开测
                            </span>
                          </button>

                          <button
                            type="button"
                            className="writer-mobile-item"
                            disabled={!session.snapshot}
                            onClick={() => openStudioTab('live')}
                          >
                            <span className="writer-mobile-item-title">
                              <i className="prompt-vp-swatch is-red" />
                              <span>Prompt 实时视窗</span>
                            </span>
                            <span className="writer-mobile-item-desc">
                              查看本轮注入与回复 · 支持后退、重Roll与导出诊断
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
      )}

      {/* Quick Chapter Jump Dialog */}
      <Dialog.Root open={checkpointsOpen} onOpenChange={setCheckpointsOpen}>
        <AnimatePresence>
          {checkpointsOpen && (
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
                    onCloseAutoFocus={handleModalCloseFocus}
                    aria-describedby={undefined}
                  >
                    <motion.div
                      className="xueluo-dialog-content writer-modal-card"
                      variants={dialogVariants}
                      initial="hidden"
                      animate="visible"
                      exit="exit"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <Dialog.Title className="xueluo-dialog-title">
                          跳转测试（章节直达）
                        </Dialog.Title>
                        <Dialog.Close asChild>
                          <button type="button" className="icon-btn" aria-label="关闭">
                            <IconClose size={16} />
                          </button>
                        </Dialog.Close>
                      </div>
                      <p className="xueluo-dialog-desc">
                        点一下即刻新建独立测试档跳到对应场景，不会覆盖原有存档。需要自定义日期/地点可前往「小笺 → 跳转测试」。
                      </p>
                      <div
                        className="mac-scroll"
                        style={{ overflowY: 'auto', maxHeight: '58vh', display: 'flex', flexDirection: 'column', gap: 12, paddingRight: 4 }}
                      >
                        {acts.map((act) => (
                          <div key={act} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--brass)' }}>
                              {act}
                            </span>
                            <div className="checkpoint-list">
                              {WRITER_CHECKPOINT_PRESETS.filter((p) => p.act === act).map((cp) => (
                                <button
                                  key={cp.id}
                                  type="button"
                                  className="checkpoint-item"
                                  disabled={session.busy}
                                  onClick={() => void handleJumpCheckpoint(cp.id)}
                                >
                                  <div className="checkpoint-item-top">
                                    <span className="checkpoint-item-title">{cp.title}</span>
                                    <span className="checkpoint-tag-pill tabular">{cp.dateLabel}</span>
                                  </div>
                                  <p className="checkpoint-item-desc">{cp.desc}</p>
                                </button>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </motion.div>
                  </Dialog.Content>
                </motion.div>
              </Dialog.Overlay>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>

      {/* Inline Viewport for Mobile (DesktopShell mounts docked viewport in 3-col split) */}
      {renderViewportInline && (
        <WriterPromptViewport
          open={promptViewportOpen}
          onClose={() => setPromptViewportOpen(false)}
          mode={mode}
          activeTab={activeTab}
          onActiveTabChange={setActiveTab}
          session={session}
          lastEditedHint={lastEditedHint}
          onLastEditedHintChange={setLastEditedHint}
        />
      )}
    </>
  );
}
