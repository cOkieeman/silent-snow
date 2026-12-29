import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getCachedAsset } from '../contracts/assetManifest';
import { ConfirmDialog } from '../design/ConfirmDialog';
import {
  IconBookOpen,
  IconCheck,
  IconClose,
  IconEdit,
  IconTrash
} from '../design/icons';
import { backdropVariants, sheetUpVariants, useRestoreFocus } from '../design/motion';
import type { AppUpdaterController } from '../platform/appUpdater';
import { triggerHaptic } from '../platform/bridge';
import { audioEngine } from '../presentation/audioEngine';
import { resolveFallbackBgId } from '../presentation/CharacterStage';
import { SnowCanvas } from '../presentation/SnowCanvas';
import type { GameSessionController } from '../session/useGameSession';
import './shell.css';
import './title.css';

interface TitleViewProps {
  session: GameSessionController;
  active?: boolean;
  updater?: AppUpdaterController;
}

function formatRelativeUpdatedAt(iso?: string): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts) || ts < Date.UTC(2020, 0, 1)) return null;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 7) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 普通新局先读正式导语，点「开始正篇」后进入永定门。 */
export function TitleView({ session, active = true, updater }: TitleViewProps) {
  const {
    manifest,
    snapshot,
    campaigns,
    busy,
    prefs,
    startNewCampaign,
    loadCampaign,
    renameCampaign,
    deleteCampaign,
    setSection
  } = session;

  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const [savesOpen, setSavesOpen] = useState(false);
  const { handleCloseAutoFocus: handleSavesCloseFocus } = useRestoreFocus(savesOpen);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [pendingDeleteCampaign, setPendingDeleteCampaign] = useState<{
    id: string;
    title: string;
  } | null>(null);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus({ preventScroll: true });
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const heroArt = getCachedAsset(manifest, 'cg_01');

  const visibleCampaigns = useMemo(() => {
    const filtered = prefs.developerMode
      ? campaigns
      : campaigns.filter((c) => !/^(开发检查点|S0\d)/.test(c.title));
    return [...filtered].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  }, [campaigns, prefs.developerMode]);

  const submitRename = async (campaignId: string) => {
    const clean = renameDraft.trim();
    if (!clean) return;
    const ok = await renameCampaign(campaignId, clean);
    if (ok) {
      setRenamingId(null);
      setRenameDraft('');
    }
  };

  const confirmDelete = async (campaignId: string): Promise<boolean> => {
    const ok = await deleteCampaign(campaignId);
    if (ok) {
      setPendingDeleteCampaign(null);
      triggerHaptic('warning');
    }
    return ok;
  };

  const hasProgress = Boolean(snapshot || visibleCampaigns.length);
  const resumeScene = snapshot?.scene ?? visibleCampaigns[0]?.scene;

  const startGame = () => {
    triggerHaptic('medium');
    void startNewCampaign({ opening_mode: 'read_intro' });
  };

  const handlePrimaryPlay = () => {
    if (!hasProgress) {
      startGame();
      return;
    }
    triggerHaptic('medium');
    if (snapshot) {
      setSection('play');
    } else {
      void loadCampaign(visibleCampaigns[0].campaign_id, true);
    }
  };

  return (
    <div className="title-cover">
      <div className="title-cover-bg" aria-hidden="true">
        {heroArt && <img src={heroArt.url} alt="" className="title-cover-art" draggable={false} />}
        <div className="title-cover-vignette" />
        <SnowCanvas intensity="light" disabled={session.effectiveReducedMotion || !active} />
      </div>

      <div className="title-cover-content">
        <header className="title-cover-brand">
          <div className="title-vertical-era">
            <span>顺治六年　早春北京</span>
            <span className="title-cover-seal">哀鸿</span>
          </div>
          <h1 className="title-cover-heading">雪落无声</h1>
        </header>

        <div className="title-game-lead">
          {resumeScene ? (
            <p className="title-cover-epigraph tabular">
              {resumeScene.location_label}
              <br />
              {resumeScene.lunar_date}　{resumeScene.time_of_day}
            </p>
          ) : (
            <p className="title-cover-epigraph">
              扬州城破那年，你和林翩翩分别。<br />
              算来已经四年。
            </p>
          )}
          <button
            type="button"
            className="title-game-primary-btn"
            disabled={busy}
            onClick={handlePrimaryPlay}
          >
            {hasProgress ? '继续阅读' : '开始新游戏'}
            <svg viewBox="0 0 56 16" width="54" height="18" aria-hidden="true">
              <path d="M1 9h52L43 2M53 9l-7 5" stroke="currentColor" strokeWidth="1.5" fill="none" />
            </svg>
          </button>
        </div>

        <nav className="title-game-menu" aria-label="主菜单">
          {hasProgress && (
            <button type="button" className="title-game-link" disabled={busy} onClick={startGame}>
              开始新游戏
            </button>
          )}

          {(hasProgress || prefs.developerMode) && (
            <button
              type="button"
              className="title-game-link"
              onClick={() => {
                triggerHaptic('light');
                setSavesOpen(true);
              }}
            >
              读取存档
            </button>
          )}

          <button
            type="button"
            className="title-game-link"
            onClick={() => {
              triggerHaptic('light');
              setSection('archive');
            }}
          >
            画廊与回顾
          </button>

          <button
            type="button"
            className="title-game-link"
            onClick={() => {
              triggerHaptic('light');
              setSection('settings');
            }}
          >
            设置
          </button>

          {updater?.hasPendingBanner && updater.state.available && (
            <button
              type="button"
              className="title-game-link title-update-badge tabular"
              onClick={() => {
                triggerHaptic('light');
                updater.openDialog();
              }}
            >
              <span className="title-update-dot" aria-hidden="true" />
              <span>新版 v{updater.state.available.version}</span>
            </button>
          )}
        </nav>
      </div>

      {/* Frosted Save Library & Developer Checkpoints Sheet (Radix Dialog + Motion) */}
      <Dialog.Root open={savesOpen} onOpenChange={setSavesOpen}>
        <AnimatePresence>
          {savesOpen && (
            <Dialog.Portal forceMount>
              <Dialog.Overlay asChild forceMount>
                <motion.div
                  className="title-saves-backdrop"
                  variants={backdropVariants}
                  initial="hidden"
                  animate="visible"
                  exit="exit"
                >
                  <Dialog.Content
                    asChild
                    forceMount
                    aria-describedby={undefined}
                    onCloseAutoFocus={handleSavesCloseFocus}
                  >
                    <motion.div
                      className="title-saves-sheet"
                      variants={sheetUpVariants}
                      initial="hidden"
                      animate="visible"
                      exit="exit"
                      onClick={(e) => e.stopPropagation()}
                    >
            <div className="title-saves-sheet-head">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 9 }}>
                <span className="cinnabar-seal-mark" style={{ width: 22, height: 22, fontSize: 9 }}>
                  <span>卷</span>
                </span>
                <Dialog.Title className="title-saves-sheet-title">读取存档</Dialog.Title>
                {visibleCampaigns.length > 0 && (
                  <span className="title-section-note tabular">{visibleCampaigns.length} 份</span>
                )}
              </div>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭存档册"
                >
                  <IconClose size={18} />
                </button>
              </Dialog.Close>
            </div>

            <div className="title-saves-sheet-body mac-scroll">
              <div className="title-sheet-quick-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ flex: 1 }}
                  disabled={busy}
                  onClick={() => {
                    setSavesOpen(false);
                    startGame();
                  }}
                >
                  <IconBookOpen size={15} />
                  <span>开始新游戏</span>
                </button>
              </div>

              {visibleCampaigns.length === 0 ? (
                <div className="mac-group">
                  <div className="mac-row">
                    <div className="mac-row-info">
                      <span className="mac-row-label">暂无本地存档</span>
                      <span className="mac-row-desc">点击上方「开始新游戏」，从导语开始。</span>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="save-scroll-list">
                  {visibleCampaigns.map((camp) => {
                    const isRenaming = renamingId === camp.campaign_id;
                    const thumbAsset = getCachedAsset(
                      manifest,
                      resolveFallbackBgId(camp.scene.location_label)
                    );
                    const isCurrent = snapshot?.campaign_id === camp.campaign_id;
                    return (
                      <div key={camp.campaign_id} className="save-scroll-card">
                        {isRenaming ? (
                          <form
                            className="save-rename-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void submitRename(camp.campaign_id);
                            }}
                          >
                            <input
                              ref={renameInputRef}
                              type="text"
                              className="mac-input"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  setRenamingId(null);
                                  setRenameDraft('');
                                }
                              }}
                              aria-label="存档新名称"
                            />
                            <button
                              type="submit"
                              className="btn btn-primary"
                              style={{ minHeight: 34, padding: '0 12px' }}
                              disabled={busy || renameDraft.trim().length === 0}
                            >
                              <IconCheck size={14} />
                              <span>保存</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-subtle"
                              style={{ minHeight: 34, padding: '0 10px' }}
                              onClick={() => {
                                setRenamingId(null);
                                setRenameDraft('');
                              }}
                            >
                              <IconClose size={14} />
                              <span>取消</span>
                            </button>
                          </form>
                        ) : (
                          <>
                            <div className="save-scroll-main">
                              <div className="save-thumb-frame">
                                {thumbAsset?.url && (
                                  <img
                                    src={thumbAsset.url}
                                    alt={camp.scene.location_label}
                                    className="save-scroll-thumb"
                                    draggable={false}
                                  />
                                )}
                              </div>
                              <div className="save-scroll-info">
                                <span className="save-scroll-title">
                                  <span>{camp.title}</span>
                                  {isCurrent && <span className="save-now-tag">当前</span>}
                                </span>
                                <span className="save-scroll-meta tabular">
                                  {camp.scene.lunar_date} · {camp.scene.time_of_day} ·{' '}
                                  {camp.scene.location_label}
                                  {(() => {
                                    const rel = formatRelativeUpdatedAt(camp.updated_at);
                                    return rel ? ` · ${rel}` : '';
                                  })()}
                                </span>
                              </div>
                            </div>
                            <div className="save-row-actions">
                              <button
                                type="button"
                                className="icon-btn"
                                disabled={busy}
                                onClick={() => {
                                  setRenamingId(camp.campaign_id);
                                  setRenameDraft(camp.title);
                                }}
                                aria-label="重命名存档"
                                title="重命名"
                              >
                                <IconEdit size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn"
                                disabled={busy}
                                onClick={() => {
                                  setRenamingId(null);
                                  setPendingDeleteCampaign({
                                    id: camp.campaign_id,
                                    title: camp.title
                                  });
                                }}
                                aria-label="删除存档"
                                title="删除"
                              >
                                <IconTrash size={15} />
                              </button>
                              <button
                                type="button"
                                className={`btn ${isCurrent ? 'btn-cinnabar' : 'btn-ghost'}`}
                                style={{ minHeight: 32, padding: '0 13px', fontSize: 12.5 }}
                                disabled={busy}
                                onClick={() => {
                                  audioEngine.playUiSfx('click');
                                  setSavesOpen(false);
                                  triggerHaptic('light');
                                  void loadCampaign(camp.campaign_id, true);
                                }}
                              >
                                续读
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Developer Checkpoints — hidden unless Developer Mode enabled in Settings */}
              {prefs.developerMode && (
                <section className="title-sheet-dev-section">
                  <div className="title-section-head">
                    <h3 className="title-section-heading" style={{ fontSize: 15 }}>
                      场景调试入口
                    </h3>
                    <span className="title-section-note">开发者模式</span>
                  </div>
                  <div className="checkpoint-list" style={{ marginTop: 10 }}>
                    {[
                      { id: 'S01_GATE' as const, title: '永定门外', tag: 'S01', desc: '入城排队与首次判定' },
                      { id: 'S02_PIANPIAN' as const, title: '偏院门边', tag: 'S02', desc: '当面交谈、立绘与画卷' },
                      { id: 'S03_WALL' as const, title: '偏院外廊', tag: 'S03', desc: '隔门闻声边界' },
                      { id: 'S03_UNKNOWN_VOICE' as const, title: '未知声源', tag: 'S03', desc: '未辨身份保护' }
                    ].map((cp) => (
                      <button
                        key={cp.id}
                        type="button"
                        className="checkpoint-item"
                        disabled={busy}
                        onClick={() => {
                          setSavesOpen(false);
                          void startNewCampaign({ opening_mode: 'skip_intro', dev_checkpoint_id: cp.id });
                        }}
                      >
                        <div className="checkpoint-item-top">
                          <span className="checkpoint-item-title">{cp.title}</span>
                          <span className="checkpoint-tag-pill tabular">{cp.tag}</span>
                        </div>
                        <p className="checkpoint-item-desc">{cp.desc}</p>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>
                    </motion.div>
                  </Dialog.Content>
                </motion.div>
              </Dialog.Overlay>
            </Dialog.Portal>
          )}
        </AnimatePresence>
      </Dialog.Root>

      <ConfirmDialog
        open={Boolean(pendingDeleteCampaign)}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteCampaign(null);
        }}
        title="删除本地存档？"
        description={
          pendingDeleteCampaign
            ? `确定删除存档「${pendingDeleteCampaign.title}」吗？这局的所有分支和进度都会一并删除，无法恢复。`
            : ''
        }
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={async () => {
          if (!pendingDeleteCampaign) return true;
          return confirmDelete(pendingDeleteCampaign.id);
        }}
      />
    </div>
  );
}
