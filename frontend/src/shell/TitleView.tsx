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
  IconKey,
  IconTrash
} from '../design/icons';
import { backdropVariants, sheetUpVariants, useRestoreFocus } from '../design/motion';
import { triggerHaptic } from '../platform/bridge';
import { audioEngine } from '../presentation/audioEngine';
import { resolveFallbackBgId } from '../presentation/CharacterStage';
import { SnowCanvas } from '../presentation/SnowCanvas';
import type { GameSessionController } from '../session/useGameSession';
import './shell.css';

interface TitleViewProps {
  session: GameSessionController;
  active?: boolean;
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

/**
 * 卷首 — Full-Bleed Cinematic Game Cover (PC Widescreen + Mobile Vertical Plaque).
 * Lets cg_01 oil artwork lead from pixel zero with live drifting early-spring snow;
 * save-slot management & developer checkpoints live in an on-demand frosted drawer
 * so the cover stays 100% film-frame immersive with zero SaaS-table clutter.
 */
export function TitleView({ session, active = true }: TitleViewProps) {
  const {
    manifest,
    snapshot,
    campaigns,
    busy,
    prefs,
    modelConfig,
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
  const needsModelSetup =
    session.engineKind === 'real_local_engine' && modelConfig && !modelConfig.has_api_key;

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

  const handlePrimaryPlay = () => {
    triggerHaptic('medium');
    if (snapshot) {
      setSection('play');
    } else if (visibleCampaigns.length > 0) {
      void loadCampaign(visibleCampaigns[0].campaign_id, true);
    } else {
      void startNewCampaign({ opening_mode: 'read_intro' });
    }
  };

  const primaryLabel =
    snapshot || visibleCampaigns.length > 0 ? '继续游戏' : '开始游戏';

  const activeProgressText = snapshot
    ? `${snapshot.scene.location_label} · ${snapshot.scene.lunar_date} ${snapshot.scene.time_of_day}`
    : visibleCampaigns[0]
      ? `${visibleCampaigns[0].scene.location_label} · ${visibleCampaigns[0].scene.lunar_date}`
      : null;

  return (
    <div className="title-cover">
      {/* Full-bleed oil artwork backdrop with atmospheric ink-pine sweep */}
      <div className="title-cover-bg" aria-hidden="true">
        {heroArt && <img src={heroArt.url} alt="" className="title-cover-art" draggable={false} />}
        <div className="title-cover-vignette" />
        <SnowCanvas intensity="light" disabled={session.effectiveReducedMotion || !active} />
      </div>

      {/* Classical four-corner mounting hairline */}
      <div className="title-cover-frame" aria-hidden="true">
        <span className="hui-corner hui-corner-tl" />
        <span className="hui-corner hui-corner-tr" />
        <span className="hui-corner hui-corner-bl" />
        <span className="hui-corner hui-corner-br" />
      </div>

      {/* Main foreground layout (Fullscreen classic game title menu on PC; vertical plaque + sleek menu on Mobile) */}
      <div className="title-cover-content">
        <header className="title-cover-brand title-brand-editorial">
          <span className="title-vertical-era">顺治六年 · 早春北京</span>
          <div className="title-brand-text-col">
            <h1 className="title-cover-heading">雪落无声</h1>
            <p className="title-cover-epigraph">永定门外暮寒，一卷旧稿，四年别离。</p>
          </div>
        </header>

        <nav className="title-game-menu" aria-label="主菜单">
          <button
            type="button"
            className="title-game-primary-btn"
            disabled={busy}
            onClick={handlePrimaryPlay}
          >
            <strong>{primaryLabel}</strong>
            {activeProgressText && (
              <span className="tabular">上次进度：{activeProgressText}</span>
            )}
          </button>

          <button
            type="button"
            className="title-game-link"
            disabled={busy}
            onClick={() => {
              triggerHaptic('light');
              void startNewCampaign({ opening_mode: 'read_intro' });
            }}
          >
            <span>开始新游戏</span>
          </button>

          <button
            type="button"
            className="title-game-link"
            onClick={() => {
              triggerHaptic('light');
              setSavesOpen(true);
            }}
          >
            <span>
              读取存档{visibleCampaigns.length > 0 ? `（${visibleCampaigns.length}）` : ''}
            </span>
          </button>

          <button
            type="button"
            className="title-game-link"
            onClick={() => {
              triggerHaptic('light');
              setSection('archive');
            }}
          >
            <span>画廊与回顾</span>
          </button>

          <button
            type="button"
            className="title-game-link"
            onClick={() => {
              triggerHaptic('light');
              setSection('settings');
            }}
          >
            <span>设置</span>
          </button>

          {needsModelSetup && !session.builtinModel.available && (
            <button
              type="button"
              className="title-api-hint-btn"
              style={{ marginTop: 8 }}
              onClick={() => setSection('settings')}
            >
              <IconKey size={14} />
              <span>尚未配置 AI 线路 · 前往设置</span>
            </button>
          )}
        </nav>
      </div>

      {/* Discreet bottom-right authorial seal mark */}
      <div className="title-cover-colophon" aria-hidden="true">
        <span>卷二十三</span>
        <span className="cinnabar-seal-mark" style={{ width: 25, height: 25, fontSize: 9.5 }}>
          <span>哀</span>
          <span>鸿</span>
        </span>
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
                    void startNewCampaign({ opening_mode: 'read_intro' });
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
                      <span className="mac-row-label">暂无本地手卷</span>
                      <span className="mac-row-desc">点击上方「从序言新开一局」，步入顺治六年的永定门。</span>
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
            ? `确定要永久移除手卷「${pendingDeleteCampaign.title}」吗？该局的所有分支与进度都会一并清除，无法撤销。`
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
