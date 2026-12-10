import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IconChevronLeft,
  IconClose,
  IconEye,
  IconEyeOff,
  IconMenu,
  IconMinus,
  IconMoon,
  IconRestore,
  IconSquare,
  IconStage,
  IconSun,
  IconUserNote
} from '../design/icons';
import { getCachedAsset } from '../contracts/assetManifest';
import { HistoryArchiveView } from '../history/HistoryArchiveView';
import { getDesktopBridge, type DesktopWindowState } from '../platform/desktopWindow';
import { PlayComposer } from '../play/PlayComposer';
import { StatusDrawer } from '../play/StatusDrawer';
import { WriterPlayBar } from '../play/WriterPlayBar';
import {
  WriterPromptViewport,
  type WriterLastEditedHint,
  type WriterViewportTab
} from '../play/WriterPromptViewport';
import { AudioBar } from '../presentation/AudioBar';
import { audioEngine } from '../presentation/audioEngine';
import { CharacterStage, resolveFallbackBgId } from '../presentation/CharacterStage';
import { NovelReader } from '../reader/NovelReader';
import type { GameSessionController } from '../session/useGameSession';
import { SettingsView } from '../settings/SettingsView';
import { TitleView } from './TitleView';
import './shell.css';

interface DesktopShellProps {
  session: GameSessionController;
}

/**
 * PC Wide-Screen Game Shell:
 * Frameless single topbar across ALL views (zero SaaS left sidebar rail anywhere),
 * Esc Pause Scroll overlay during Play, and unified top-bar return on Archive / Settings.
 */
export function DesktopShell({ session }: DesktopShellProps) {
  const { section, setSection, snapshot, blocks, campaigns, prefs, updatePrefs, manifest, busy } = session;
  const [statusOpen, setStatusOpen] = useState(false);
  const [escMenuOpen, setEscMenuOpen] = useState(false);
  const [escPane, setEscPane] = useState<'saves' | 'quick'>('saves');
  const [desktopGaze, setDesktopGaze] = useState(false);
  const [demoPreviewSprite, setDemoPreviewSprite] = useState<string | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [liveStageWidth, setLiveStageWidth] = useState<number | null>(null);
  const [promptViewportOpen, setPromptViewportOpen] = useState(false);
  const [promptViewportTab, setPromptViewportTab] = useState<WriterViewportTab>('live');
  const [lastEditedHint, setLastEditedHint] = useState<WriterLastEditedHint | null>(null);
  const [promptPaneWidth, setPromptPaneWidth] = useState(410);
  const [isDraggingPromptSplit, setIsDraggingPromptSplit] = useState(false);
  const [canDockPrompt, setCanDockPrompt] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1180 : true
  );
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const stagePaneRef = useRef<HTMLDivElement | null>(null);
  const promptPaneRef = useRef<HTMLDivElement | null>(null);
  const desktop = getDesktopBridge();
  const isMacDesktop = desktop?.platform === 'darwin';
  const [winState, setWinState] = useState<DesktopWindowState>({
    maximized: false,
    alwaysOnTop: false,
    fullScreen: false
  });

  useEffect(() => {
    if (!desktop) return;
    void desktop.windowControl.getWindowState().then(setWinState);
    return desktop.windowControl.onWindowStateChange(setWinState);
  }, [desktop]);

  // Clear local expression preview whenever real runtime changes stage asset
  useEffect(() => {
    setDemoPreviewSprite(null);
  }, [snapshot?.active_stage.character_asset_id, snapshot?.campaign_id]);

  // Close Prompt Viewport immediately if Writer/Developer Mode is turned off
  useEffect(() => {
    if (!prefs.developerMode) {
      setPromptViewportOpen(false);
    }
  }, [prefs.developerMode]);

  // Dock Prompt Viewport side-by-side on wide PC (>=1180px); auto-fallback to overlay drawer on narrower windows
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 1180px)');
    const sync = () => setCanDockPrompt(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Reset transient play overlays when leaving Play view
  useEffect(() => {
    if (section !== 'play') {
      setEscMenuOpen(false);
      setDesktopGaze(false);
    }
  }, [section]);

  const toggleEscMenu = (force?: boolean) => {
    setEscMenuOpen((prev) => {
      const next = typeof force === 'boolean' ? force : !prev;
      if (next !== prev) {
        audioEngine.playUiSfx('paper');
      }
      return next;
    });
  };

  const visibleCampaigns = useMemo(() => {
    const filtered = prefs.developerMode
      ? campaigns
      : campaigns.filter((c) => !/^(开发检查点|S0\d)/.test(c.title));
    return [...filtered].sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  }, [campaigns, prefs.developerMode]);

  // Standard desktop keyboard shortcuts: Esc pause scroll, H pure gaze, Ctrl+\ sidebar, Ctrl+1..4 tabs, Ctrl+B stage, Ctrl+I status, Ctrl+T theme
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = Boolean(target?.closest('input, textarea, [contenteditable="true"]'));

      // Bare keys outside inputs: Escape toggles Pause Scroll on Play or returns cleanly from Archive/Settings; H toggles Pure Gaze
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'Escape') {
          if (session.activeCgCue || session.galleryCgAssetId) return;
          if (section === 'play') {
            if (statusOpen) {
              setStatusOpen(false);
              return;
            }
            if (desktopGaze) {
              setDesktopGaze(false);
              return;
            }
            if (!inEditable) {
              e.preventDefault();
              toggleEscMenu();
            }
            return;
          }
          if ((section === 'archive' || section === 'settings') && !inEditable) {
            e.preventDefault();
            audioEngine.playUiSfx('paper');
            setSection(snapshot ? 'play' : 'title');
            return;
          }
        }
        if (
          (e.key === 'h' || e.key === 'H') &&
          !inEditable &&
          section === 'play' &&
          !escMenuOpen &&
          !statusOpen &&
          !session.activeCgCue &&
          !session.galleryCgAssetId
        ) {
          e.preventDefault();
          audioEngine.playUiSfx('paper');
          setDesktopGaze((g) => !g);
          return;
        }
      }

      if (!(e.metaKey || e.ctrlKey)) return;

      if (e.key === '1') {
        e.preventDefault();
        setSection('title');
      } else if (e.key === '2' && snapshot) {
        e.preventDefault();
        setSection('play');
      } else if (e.key === '3') {
        e.preventDefault();
        setSection('archive');
      } else if (e.key === '4') {
        e.preventDefault();
        setSection('settings');
      } else if (e.key === ',' && !e.shiftKey) {
        e.preventDefault();
        setEscMenuOpen(false);
        setSection('settings');
      } else if (e.key.toLowerCase() === 'b' && !e.shiftKey && !inEditable && section === 'play') {
        e.preventDefault();
        updatePrefs({ stageVisibleDesktop: !prefs.stageVisibleDesktop });
      } else if (e.key.toLowerCase() === 'i' && !e.shiftKey && !inEditable && section === 'play' && snapshot) {
        e.preventDefault();
        setStatusOpen((prev) => !prev);
      } else if (e.key.toLowerCase() === 't' && !e.shiftKey) {
        if (desktop && !inEditable) {
          e.preventDefault();
          updatePrefs({ theme: prefs.theme === 'paper' ? 'ink' : 'paper' });
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    snapshot,
    section,
    setSection,
    desktop,
    prefs.theme,
    prefs.stageVisibleDesktop,
    updatePrefs,
    escMenuOpen,
    desktopGaze,
    statusOpen,
    session.activeCgCue,
    session.galleryCgAssetId
  ]);

  // Draggable stage/reader width divider (remembers user preference; double-click resets)
  const handleSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!prefs.stageVisibleDesktop || !splitContainerRef.current || !stagePaneRef.current) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = stagePaneRef.current.getBoundingClientRect().width;
    const maxAllowed = Math.min(
      640,
      Math.max(360, splitContainerRef.current.getBoundingClientRect().width - 420)
    );
    let latestWidth = startWidth;
    setIsDraggingSplit(true);
    setLiveStageWidth(startWidth);

    const onMove = (ev: PointerEvent) => {
      const next = Math.round(Math.max(300, Math.min(maxAllowed, startWidth + (ev.clientX - startX))));
      latestWidth = next;
      setLiveStageWidth(next);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsDraggingSplit(false);
      setLiveStageWidth(null);
      updatePrefs({ desktopStageWidthPx: latestWidth });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Draggable right Prompt Viewport width divider (double-click resets to 410px)
  const handlePromptSplitPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!splitContainerRef.current || !promptPaneRef.current) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = promptPaneRef.current.getBoundingClientRect().width;
    const maxAllowed = Math.min(
      580,
      Math.max(340, splitContainerRef.current.getBoundingClientRect().width - 480)
    );
    setIsDraggingPromptSplit(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.round(
        Math.max(320, Math.min(maxAllowed, startWidth + (startX - ev.clientX)))
      );
      setPromptPaneWidth(next);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setIsDraggingPromptSplit(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const isPromptDocked = Boolean(prefs.developerMode && promptViewportOpen && canDockPrompt);

  const effectiveStageWidthPx =
    liveStageWidth ?? (prefs.desktopStageWidthPx > 0 ? prefs.desktopStageWidthPx : null);
  const routeKey = snapshot ? `${snapshot.campaign_id}:${snapshot.branch_id}` : '';
  const isRealEngine = session.engineKind === 'real_local_engine';
  const isLocalApiReady = Boolean(session.modelConfig?.has_api_key);
  const isTitleFullscreen = section === 'title';
  const isPlayImmersive = section === 'play' && Boolean(snapshot);
  const subpageTitle = section === 'archive' ? '画廊与回顾' : section === 'settings' ? '设置' : null;

  return (
    <div
      className={`desktop-shell xueluo-paper-grain ${isMacDesktop ? 'is-macos' : ''} ${isTitleFullscreen ? 'is-title-fullscreen' : ''} ${!isTitleFullscreen ? 'is-play-immersive' : ''}`}
    >
      {/* Unified Frameless Topbar across ALL views (zero SaaS left sidebar rail) */}
      <header
        className={`desktop-topbar ${desktop ? 'is-electron' : ''} ${isMacDesktop ? 'is-macos' : ''} ${winState.fullScreen ? 'is-macos-fullscreen' : ''} ${isTitleFullscreen ? 'is-on-title' : 'is-play-bar'}`}
        onDoubleClick={(e) => {
          if (desktop && !(e.target as HTMLElement).closest('button, input, a')) {
            void desktop.windowControl.toggleMaximize();
          }
        }}
      >
        <div className="desktop-topbar-left">
          {isPlayImmersive ? (
            <>
              <button
                type="button"
                className={`tb-craft-btn ${escMenuOpen ? 'is-active' : ''}`}
                onClick={() => toggleEscMenu()}
                aria-label="打开卷轴菜单"
                title="卷轴菜单（ESC）"
              >
                <IconMenu size={14} />
                <span>菜单</span>
                <kbd className="tb-craft-kbd">ESC</kbd>
              </button>
              <button
                type="button"
                className={`tb-craft-btn ${desktopGaze ? 'is-active' : ''}`}
                onClick={() => {
                  audioEngine.playUiSfx('paper');
                  setDesktopGaze((g) => !g);
                }}
                aria-label={desktopGaze ? '返回书卷' : '纯赏画模式'}
                title={desktopGaze ? '返回书卷（H）' : '隐藏文字纯赏画卷（H）'}
              >
                {desktopGaze ? <IconEyeOff size={14} /> : <IconEye size={14} />}
                <span>{desktopGaze ? '返回书卷' : '纯赏画'}</span>
                <kbd className="tb-craft-kbd">H</kbd>
              </button>
            </>
          ) : (
            !isTitleFullscreen && (
              <>
                <button
                  type="button"
                  className="tb-craft-btn"
                  onClick={() => {
                    audioEngine.playUiSfx('paper');
                    setSection(snapshot ? 'play' : 'title');
                  }}
                  aria-label={snapshot ? '返回游玩' : '返回封面'}
                  title={snapshot ? '返回游玩（ESC）' : '返回封面（ESC）'}
                >
                  <IconChevronLeft size={14} />
                  <span>{snapshot ? '返回游玩' : '返回封面'}</span>
                  <kbd className="tb-craft-kbd">ESC</kbd>
                </button>
                <button
                  type="button"
                  className="tb-craft-btn"
                  onClick={() => {
                    audioEngine.playUiSfx('click');
                    setSection(section === 'archive' ? 'settings' : 'archive');
                  }}
                >
                  <span>{section === 'archive' ? '设置' : '画廊与回顾'}</span>
                </button>
                {snapshot && (
                  <button
                    type="button"
                    className="tb-craft-btn"
                    onClick={() => {
                      audioEngine.playUiSfx('click');
                      setSection('title');
                    }}
                  >
                    <span>封面</span>
                  </button>
                )}
              </>
            )
          )}
        </div>

        {/* Single centered title across Play, Archive, and Settings */}
        {isPlayImmersive && snapshot ? (
          <div
            className="desktop-center-title tabular"
            title={`${snapshot.scene.lunar_date} · ${snapshot.scene.location_label}`}
          >
            <strong>雪落无声</strong>
            <span className="desktop-center-diamond" aria-hidden="true" />
            <span>
              {snapshot.scene.lunar_date} · {snapshot.scene.location_label}
            </span>
          </div>
        ) : (
          subpageTitle && (
            <div className="desktop-center-title">
              <strong>雪落无声</strong>
              <span className="desktop-center-diamond" aria-hidden="true" />
              <span>{subpageTitle}</span>
            </div>
          )
        )}

        <div className="desktop-topbar-right">
          <AudioBar
            manifest={manifest}
            cues={session.cues}
            storyBlocks={session.blocks}
            trackId={snapshot?.active_stage.bgm_asset_id ?? 'bgm_default'}
            trackTitle={snapshot?.active_stage.bgm_title ?? null}
            sceneLocation={snapshot?.scene.location_label ?? null}
            endingPhase={snapshot?.ending?.phase ?? null}
            playing={session.audioPlaying}
            muted={prefs.audioMuted}
            volume={prefs.audioVolume}
            bgmVolume={prefs.audioBgmVolume}
            ambienceVolume={prefs.audioAmbienceVolume}
            sfxVolume={prefs.audioSfxVolume}
            variant={isTitleFullscreen ? 'dark' : 'default'}
            onTogglePlay={(tid, url) => void session.toggleAudioPlayback(tid, url)}
          />

          {!isTitleFullscreen && section === 'play' && snapshot && !desktopGaze && (
            <button
              type="button"
              className={`icon-btn ${statusOpen ? 'is-active' : ''}`}
              onClick={() => setStatusOpen((o) => !o)}
              aria-label="查看方知宥近况"
              title="近况与本事（Ctrl+I）"
            >
              <IconUserNote size={17} />
            </button>
          )}

          {!isTitleFullscreen && section === 'play' && !desktopGaze && (
            <button
              type="button"
              className={`icon-btn ${prefs.stageVisibleDesktop ? 'is-active' : ''}`}
              onClick={() => updatePrefs({ stageVisibleDesktop: !prefs.stageVisibleDesktop })}
              aria-label={prefs.stageVisibleDesktop ? '收起人物戏台' : '展开人物戏台'}
              title={
                prefs.stageVisibleDesktop
                  ? '收起左侧戏台（Ctrl+B）'
                  : '展开左侧人物戏台（Ctrl+B）'
              }
            >
              <IconStage size={18} />
            </button>
          )}

          {!isTitleFullscreen && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                audioEngine.playUiSfx('click');
                updatePrefs({ theme: prefs.theme === 'paper' ? 'ink' : 'paper' });
              }}
              aria-label={prefs.theme === 'paper' ? '切换寒夜墨卷' : '切换宣纸日卷'}
              title={prefs.theme === 'paper' ? '切换寒夜墨卷' : '切换宣纸日卷'}
            >
              {prefs.theme === 'paper' ? <IconMoon size={17} /> : <IconSun size={17} />}
            </button>
          )}

          {desktop && !isMacDesktop && (
            <div className="win-controls-group">
              <button
                type="button"
                className="win-ctrl-btn"
                onClick={() => void desktop.windowControl.minimize()}
                aria-label="最小化"
              >
                <IconMinus size={14} />
              </button>
              <button
                type="button"
                className="win-ctrl-btn"
                onClick={() => void desktop.windowControl.toggleMaximize()}
                aria-label={winState.maximized ? '还原窗口' : '最大化'}
              >
                {winState.maximized ? <IconRestore size={13} /> : <IconSquare size={13} />}
              </button>
              <button
                type="button"
                className="win-ctrl-btn is-close"
                onClick={() => void desktop.windowControl.close()}
                aria-label="关闭窗口"
              >
                <IconClose size={15} />
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="desktop-body">
        {/* Workspace Canvas — full-bleed across ALL views (zero SaaS left sidebar rail) */}
        <main className="desktop-workspace">
          <div className={`workspace-pane ${section === 'title' ? '' : 'is-hidden-pane'}`}>
            <TitleView session={session} active={section === 'title'} />
          </div>

          <div className={`workspace-pane ${section === 'archive' ? '' : 'is-hidden-pane'}`}>
            <HistoryArchiveView session={session} active={section === 'archive'} />
          </div>

          <div className={`workspace-pane ${section === 'settings' ? '' : 'is-hidden-pane'}`}>
            <SettingsView session={session} active={section === 'settings'} />
          </div>

          {snapshot && (
            <div
              ref={splitContainerRef}
              className={`desktop-play-split ${section === 'play' ? '' : 'is-hidden-pane'} ${isPromptDocked ? 'is-prompt-docked' : ''} ${desktopGaze ? 'is-desktop-gaze' : ''}`}
            >
              <div
                ref={stagePaneRef}
                className={`desktop-stage-pane ${prefs.stageVisibleDesktop || desktopGaze ? '' : 'is-hidden'} ${isDraggingSplit ? 'is-resizing' : ''}`}
                style={
                  !desktopGaze && prefs.stageVisibleDesktop && effectiveStageWidthPx
                    ? { width: `${effectiveStageWidthPx}px`, maxWidth: 'none' }
                    : undefined
                }
              >
                <CharacterStage
                  manifest={manifest}
                  stage={snapshot.active_stage}
                  scene={snapshot.scene}
                  routeKey={routeKey}
                  mode="desktop"
                  desktopGaze={desktopGaze}
                  reducedMotion={session.effectiveReducedMotion || section !== 'play'}
                  demoPreviewSpriteId={demoPreviewSprite}
                  onDemoPreviewSprite={setDemoPreviewSprite}
                  showExpressionPreviewStrip={
                    prefs.developerMode && snapshot.checkpoint_tag === 'S02'
                  }
                />
                {!desktopGaze && <div className="desktop-stage-feather" aria-hidden="true" />}
              </div>

              {prefs.stageVisibleDesktop && !desktopGaze && (
                <div
                  className={`desktop-split-handle ${isDraggingSplit ? 'is-dragging' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖拽调整戏台与书卷宽度（双击恢复默认）"
                  title="拖拽调整戏台宽度 · 双击还原"
                  onPointerDown={handleSplitPointerDown}
                  onDoubleClick={() => updatePrefs({ desktopStageWidthPx: 0 })}
                />
              )}

              <div className="desktop-reader-pane">
                {(() => {
                  const ambientBg = getCachedAsset(
                    manifest,
                    snapshot.active_stage.background_asset_id
                  );
                  return ambientBg?.url ? (
                    <>
                      <img
                        src={ambientBg.url}
                        alt=""
                        aria-hidden="true"
                        className="desktop-reader-ambient-bg"
                        draggable={false}
                      />
                      <div className="desktop-reader-ambient-veil" aria-hidden="true" />
                    </>
                  ) : null;
                })()}
                {prefs.developerMode && (
                  <WriterPlayBar
                    session={session}
                    mode="desktop"
                    promptViewportOpen={promptViewportOpen}
                    onPromptViewportOpenChange={setPromptViewportOpen}
                    promptViewportTab={promptViewportTab}
                    onPromptViewportTabChange={setPromptViewportTab}
                    onLastEditedHintChange={setLastEditedHint}
                    renderViewportInline={false}
                  />
                )}
                <NovelReader
                  snapshot={snapshot}
                  blocks={blocks}
                  busy={busy}
                  isVisible={section === 'play'}
                  isGenerating={session.isGenerating}
                  generationStage={session.generationStage}
                  typewriterReveal={prefs.typewriterReveal && !session.effectiveReducedMotion}
                  fontSizePx={prefs.fontSizePx}
                  lineHeight={prefs.lineHeight}
                  needsModelConfig={isRealEngine && !isLocalApiReady}
                  turnError={session.errorBanner}
                  onOpenModelSettings={() => setSection('settings')}
                  pendingUserInput={session.pendingUserInput}
                  onConfirmIntro={() => void session.dispatchCommand('confirm_intro')}
                  onSelectSpecialty={(key) => void session.selectSpecialty(key)}
                  onConfirmGmRoll={() => void session.dispatchCommand('confirm_decision_gm_roll')}
                  onChooseSelfRoll={() => void session.dispatchCommand('choose_player_self_roll')}
                  onSubmitPlayerRoll={(raw) =>
                    void session.dispatchCommand('submit_player_roll', { raw_roll: raw })
                  }
                  onCancelDecision={() => void session.dispatchCommand('cancel_decision')}
                  onAdoptCandidate={(cid) =>
                    void session.dispatchCommand('adopt_candidate', { candidate_id: cid })
                  }
                  onStopGeneration={() => void session.dispatchCommand('stop_generation')}
                  onRetryTurn={() => void session.dispatchCommand('regenerate_latest')}
                  onRestoreInput={() => session.restoreLastInputToDraft()}
                  onCopyText={() => session.showToast('已复制该段文字')}
                  onRewriteLatest={() => void session.dispatchCommand('regenerate_latest')}
                  onContinueNarration={() => void session.dispatchCommand('continue_narration')}
                  onBacktrackTurn={(tid, seedText) => void session.backtrackFromTurn(tid, seedText)}
                  onReadingBlockChange={(bid) => session.saveReadingPosition(bid)}
                  onReadingSignal={session.handleReadingSignal}
                />

                <PlayComposer
                  snapshot={snapshot}
                  draft={session.draft}
                  composerMode={session.composerMode}
                  busy={busy}
                  errorBanner={session.errorBanner}
                  focusSeq={session.composerFocusSeq}
                  onDraftChange={session.updateDraft}
                  onModeChange={session.setComposerMode}
                  onSend={() => void session.sendInput()}
                  onQuickAction={(text) => void session.sendQuickAction(text)}
                  onContinue={() => void session.dispatchCommand('continue_narration')}
                  onFastForward={(minutes, until) => void session.fastForward(minutes, until)}
                  onStop={() => void session.dispatchCommand('stop_generation')}
                  onSyncConflict={() => void session.syncAfterConflict()}
                  onRetryOperation={() => void session.retryFailedCommand()}
                  onOpenModelSettings={() => setSection('settings')}
                  onDismissError={() => session.setErrorBanner(null)}
                  showQuickPrompts={prefs.developerMode}
                />
              </div>

              {isPromptDocked && (
                <>
                  <div
                    className={`desktop-split-handle ${isDraggingPromptSplit ? 'is-dragging' : ''}`}
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="拖拽调整 Prompt 视窗宽度（双击恢复默认）"
                    title="拖拽调整 Prompt 视窗宽度 · 双击还原"
                    onPointerDown={handlePromptSplitPointerDown}
                    onDoubleClick={() => setPromptPaneWidth(410)}
                  />
                  <div
                    ref={promptPaneRef}
                    className={`desktop-prompt-pane ${isDraggingPromptSplit ? 'is-resizing' : ''}`}
                    style={{ width: `${promptPaneWidth}px` }}
                  >
                    <WriterPromptViewport
                      open={promptViewportOpen}
                      onClose={() => setPromptViewportOpen(false)}
                      mode="desktop"
                      docked
                      activeTab={promptViewportTab}
                      onActiveTabChange={setPromptViewportTab}
                      session={session}
                      lastEditedHint={lastEditedHint}
                      onLastEditedHintChange={setLastEditedHint}
                    />
                  </div>
                </>
              )}

              {prefs.developerMode && !canDockPrompt && (
                <WriterPromptViewport
                  open={promptViewportOpen}
                  onClose={() => setPromptViewportOpen(false)}
                  mode="desktop"
                  docked={false}
                  activeTab={promptViewportTab}
                  onActiveTabChange={setPromptViewportTab}
                  session={session}
                  lastEditedHint={lastEditedHint}
                  onLastEditedHintChange={setLastEditedHint}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {/* Commercial Esc Pause Scroll Overlay (replaces permanent sidebar during Play) */}
      <AnimatePresence>
        {escMenuOpen && isPlayImmersive && (
          <motion.div
            className="esc-scroll-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => toggleEscMenu(false)}
            role="dialog"
            aria-modal="true"
            aria-label="卷轴暂停菜单"
          >
            <motion.div
              className="esc-scroll-sheet"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              <nav className="esc-scroll-nav" aria-label="游戏菜单">
                <div>
                  <div className="esc-scroll-brand">雪落无声</div>
                  <button
                    type="button"
                    className="esc-scroll-nav-btn"
                    onClick={() => {
                      audioEngine.playUiSfx('click');
                      toggleEscMenu(false);
                    }}
                  >
                    继续游玩
                  </button>
                  <button
                    type="button"
                    className={`esc-scroll-nav-btn ${escPane === 'saves' ? 'is-active' : ''}`}
                    onClick={() => {
                      audioEngine.playUiSfx('paper');
                      setEscPane('saves');
                    }}
                  >
                    读取存档
                  </button>
                  <button
                    type="button"
                    className="esc-scroll-nav-btn"
                    onClick={() => {
                      audioEngine.playUiSfx('click');
                      setEscMenuOpen(false);
                      setSection('archive');
                    }}
                  >
                    画廊与回顾
                  </button>
                  <button
                    type="button"
                    className={`esc-scroll-nav-btn ${escPane === 'quick' ? 'is-active' : ''}`}
                    onClick={() => {
                      audioEngine.playUiSfx('paper');
                      setEscPane('quick');
                    }}
                  >
                    快捷设置
                  </button>
                  <button
                    type="button"
                    className="esc-scroll-nav-btn"
                    onClick={() => {
                      audioEngine.playUiSfx('click');
                      setEscMenuOpen(false);
                      setSection('settings');
                    }}
                  >
                    全部设置
                  </button>
                  <button
                    type="button"
                    className="esc-scroll-nav-btn"
                    onClick={() => {
                      audioEngine.playUiSfx('click');
                      setEscMenuOpen(false);
                      setSection('title');
                    }}
                  >
                    返回封面
                  </button>
                </div>
                <div className="esc-scroll-hint">
                  按 ESC 收放卷轴
                  <br />
                  按 H 切换纯赏画
                </div>
              </nav>

              <div className="esc-scroll-body mac-scroll">
                {escPane === 'saves' ? (
                  <div>
                    <div className="esc-pane-head">
                      <h3>本地存档</h3>
                      <span className="tabular">{visibleCampaigns.length} 份</span>
                    </div>
                    {visibleCampaigns.length === 0 ? (
                      <p className="esc-empty-note">暂无本地存档。</p>
                    ) : (
                      <div className="save-scroll-list">
                        {visibleCampaigns.map((camp) => {
                          const thumbAsset = getCachedAsset(
                            manifest,
                            resolveFallbackBgId(camp.scene.location_label)
                          );
                          const isCurrent = snapshot?.campaign_id === camp.campaign_id;
                          return (
                            <div key={camp.campaign_id} className="save-scroll-card">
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
                                  <div className="save-scroll-title">
                                    <span>{camp.title}</span>
                                    {isCurrent && <span className="save-now-tag">当前</span>}
                                  </div>
                                  <div className="save-scroll-meta tabular">
                                    {camp.scene.lunar_date} · {camp.scene.time_of_day} ·{' '}
                                    {camp.scene.location_label}
                                  </div>
                                </div>
                              </div>
                              <div className="save-scroll-actions">
                                <button
                                  type="button"
                                  className={`btn ${isCurrent ? 'btn-cinnabar' : 'btn-ghost'}`}
                                  style={{ minHeight: 34, padding: '0 18px', fontSize: 13 }}
                                  disabled={busy}
                                  onClick={() => {
                                    audioEngine.playUiSfx('click');
                                    setEscMenuOpen(false);
                                    if (!isCurrent) {
                                      void session.loadCampaign(camp.campaign_id, true);
                                    }
                                  }}
                                >
                                  {isCurrent ? '续读' : '读档'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="esc-pane-head">
                      <h3>快捷画面与阅读</h3>
                      <button
                        type="button"
                        className="btn btn-subtle"
                        style={{ minHeight: 28, padding: '0 8px', fontSize: 12 }}
                        onClick={() => {
                          setEscMenuOpen(false);
                          setSection('settings');
                        }}
                      >
                        打开全部设置 →
                      </button>
                    </div>
                    <div className="esc-quick-rows">
                      <div className="esc-quick-row">
                        <div>
                          <div className="esc-quick-name">卷面主题</div>
                          <div className="esc-quick-hint">宣纸日卷 / 寒夜墨卷</div>
                        </div>
                        <div
                          className="segmented-control"
                          role="radiogroup"
                          aria-label="卷面主题"
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                              e.preventDefault();
                              audioEngine.playUiSfx('click');
                              updatePrefs({ theme: prefs.theme === 'paper' ? 'ink' : 'paper' });
                            }
                          }}
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={prefs.theme === 'paper'}
                            tabIndex={prefs.theme === 'paper' ? 0 : -1}
                            className={`segmented-btn ${prefs.theme === 'paper' ? 'is-active' : ''}`}
                            onClick={() => {
                              audioEngine.playUiSfx('click');
                              updatePrefs({ theme: 'paper' });
                            }}
                          >
                            宣纸
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={prefs.theme === 'ink'}
                            tabIndex={prefs.theme === 'ink' ? 0 : -1}
                            className={`segmented-btn ${prefs.theme === 'ink' ? 'is-active' : ''}`}
                            onClick={() => {
                              audioEngine.playUiSfx('click');
                              updatePrefs({ theme: 'ink' });
                            }}
                          >
                            墨卷
                          </button>
                        </div>
                      </div>

                      <div className="esc-quick-row">
                        <div>
                          <div className="esc-quick-name">正文字号</div>
                          <div className="esc-quick-hint tabular">{prefs.fontSizePx}px</div>
                        </div>
                        <input
                          type="range"
                          className="brass-slider"
                          min={15}
                          max={22}
                          step={0.5}
                          value={prefs.fontSizePx}
                          style={
                            {
                              width: 180,
                              '--slider-fill': `${((prefs.fontSizePx - 15) / 7) * 100}%`
                            } as React.CSSProperties
                          }
                          onChange={(e) => updatePrefs({ fontSizePx: Number(e.target.value) })}
                          aria-label="正文字号"
                        />
                      </div>

                      <div className="esc-quick-row">
                        <div>
                          <div className="esc-quick-name">正文行距</div>
                          <div className="esc-quick-hint tabular">{prefs.lineHeight.toFixed(2)}</div>
                        </div>
                        <input
                          type="range"
                          className="brass-slider"
                          min={1.65}
                          max={2.15}
                          step={0.05}
                          value={prefs.lineHeight}
                          style={
                            {
                              width: 180,
                              '--slider-fill': `${((prefs.lineHeight - 1.65) / 0.5) * 100}%`
                            } as React.CSSProperties
                          }
                          onChange={(e) => updatePrefs({ lineHeight: Number(e.target.value) })}
                          aria-label="正文行距"
                        />
                      </div>

                      <div className="esc-quick-row">
                        <div>
                          <div className="esc-quick-name">显文节奏</div>
                          <div className="esc-quick-hint">墨韵逐句 / 即刻全显</div>
                        </div>
                        <div
                          className="segmented-control"
                          role="radiogroup"
                          aria-label="显文节奏"
                          onKeyDown={(e) => {
                            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                              e.preventDefault();
                              updatePrefs({ typewriterReveal: !prefs.typewriterReveal });
                            }
                          }}
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={prefs.typewriterReveal}
                            tabIndex={prefs.typewriterReveal ? 0 : -1}
                            className={`segmented-btn ${prefs.typewriterReveal ? 'is-active' : ''}`}
                            onClick={() => updatePrefs({ typewriterReveal: true })}
                          >
                            墨韵逐句
                          </button>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={!prefs.typewriterReveal}
                            tabIndex={!prefs.typewriterReveal ? 0 : -1}
                            className={`segmented-btn ${!prefs.typewriterReveal ? 'is-active' : ''}`}
                            onClick={() => updatePrefs({ typewriterReveal: false })}
                          >
                            即刻全显
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <StatusDrawer
        open={statusOpen}
        snapshot={snapshot}
        onClose={() => setStatusOpen(false)}
        onOpenArchive={() => setSection('archive')}
      />
    </div>
  );
}
