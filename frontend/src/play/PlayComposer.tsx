import { useEffect, useRef, useState } from 'react';
import type { PlayerSnapshot, RuntimeErrorPayload } from '../contracts/public';
import { IconChevronRight, IconClock, IconQuestion, IconSend, IconStop } from '../design/icons';
import { audioEngine } from '../presentation/audioEngine';
import { ConflictBanner } from './ConflictBanner';
import {
  deriveComposerGateState,
  FAST_FORWARD_OPTIONS,
  getSuggestedActions,
  isSafeComposerEnterSubmit
} from './composerRules';
import './play.css';

interface PlayComposerProps {
  snapshot: PlayerSnapshot;
  draft: string;
  composerMode: 'action' | 'ooc';
  busy: boolean;
  errorBanner: RuntimeErrorPayload | null;
  onDraftChange: (v: string) => void;
  onModeChange: (m: 'action' | 'ooc') => void;
  onSend: () => void;
  onQuickAction: (text: string) => void;
  onContinue: () => void;
  onFastForward?: (minutes: number, until?: string) => void;
  onStop: () => void;
  onSyncConflict: () => void;
  onRetryOperation: () => void;
  onOpenModelSettings?: () => void;
  onDismissError: () => void;
  onInputFocus?: () => void;
  focusSeq?: number;
  compactReading?: boolean;
  showQuickPrompts?: boolean;
  suppressQuickPrompts?: boolean;
}

export function PlayComposer({
  snapshot,
  draft,
  composerMode,
  busy,
  errorBanner,
  onDraftChange,
  onModeChange,
  onSend,
  onQuickAction,
  onContinue,
  onFastForward,
  onStop,
  onSyncConflict,
  onRetryOperation,
  onOpenModelSettings,
  onDismissError,
  onInputFocus,
  focusSeq = 0,
  compactReading = false,
  showQuickPrompts = false,
  suppressQuickPrompts = false
}: PlayComposerProps) {
  const [composing, setComposing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [ffOpen, setFfOpen] = useState(false);
  const [ffUntil, setFfUntil] = useState('');
  const [ffComposing, setFfComposing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const moreWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen && !ffOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreWrapRef.current && !moreWrapRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
        setFfOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setFfOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen, ffOpen]);

  // Smooth auto-growing textarea (compact 36px baseline on mobile phones, 44px on desktop)
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const isNarrow = window.innerWidth <= 720;
    const minH = isNarrow ? 36 : 44;
    const maxH = isNarrow ? 108 : 132;
    el.style.height = 'auto';
    el.style.height = `${Math.min(maxH, Math.max(minH, el.scrollHeight))}px`;
  }, [draft]);

  // Focus composer cleanly when caller restores previous input to draft
  useEffect(() => {
    if (focusSeq <= 0) return;
    const el = textareaRef.current;
    if (!el || el.disabled) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusSeq]);

  const quickPrompts = suppressQuickPrompts
    ? []
    : getSuggestedActions(snapshot, showQuickPrompts);
  const {
    isIntroBlocked,
    canContinue,
    canFastForward,
    actionGateHint,
    softRecoveryHint,
    isInputBlocked
  } = deriveComposerGateState(snapshot, composerMode, draft, false);

  // Desktop quick-select shortcuts: press 1 / 2 / 3 (outside inputs) to adopt suggestion
  useEffect(() => {
    if (compactReading || isInputBlocked || busy || composerMode !== 'action' || quickPrompts.length === 0) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return;
      const idx = e.key === '1' ? 0 : e.key === '2' ? 1 : e.key === '3' ? 2 : -1;
      if (idx >= 0 && idx < quickPrompts.length) {
        e.preventDefault();
        audioEngine.playUiSfx('click');
        onQuickAction(quickPrompts[idx]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compactReading, isInputBlocked, busy, composerMode, quickPrompts, onQuickAction]);

  const submitCustomFastForward = () => {
    const clean = ffUntil.trim();
    if (!clean || !onFastForward || busy) return;
    setFfOpen(false);
    setFfUntil('');
    onFastForward(720, clean);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isSafeComposerEnterSubmit(e, composing)) {
      e.preventDefault();
      if (!isInputBlocked && draft.trim().length > 0 && !busy) {
        onSend();
      }
    }
  };

  return (
    <div className="composer-dock">
      <div className="composer-inner">
        <ConflictBanner
          error={errorBanner}
          onSync={onSyncConflict}
          onRetrySameOperation={onRetryOperation}
          onOpenModelSettings={onOpenModelSettings}
          onDismiss={onDismissError}
        />

        {(actionGateHint || softRecoveryHint) && !busy ? (
          <div className="action-gate-bar" role="status">
            <span>{actionGateHint ?? softRecoveryHint}</span>
          </div>
        ) : (
          snapshot.pending_question && (
            <div className="pending-question-bar" role="status">
              <span className="pending-question-dot" aria-hidden="true" />
              <span>{snapshot.pending_question.asker_display_name}正在等你回答</span>
            </div>
          )
        )}

        {!compactReading && !isInputBlocked && quickPrompts.length > 0 && composerMode === 'action' && (
          <div className="thought-slips-list" aria-label="行动建议">
            {quickPrompts.map((prompt, idx) => (
              <button
                key={prompt}
                type="button"
                className="thought-slip-btn"
                disabled={busy}
                onClick={() => {
                  audioEngine.playUiSfx('click');
                  onQuickAction(prompt);
                }}
              >
                <span className="thought-slip-num tabular" aria-hidden="true">
                  {idx + 1}
                </span>
                <span>{prompt}</span>
              </button>
            ))}
          </div>
        )}

        <div
          className={`composer-box is-stationery ${composerMode === 'ooc' ? 'is-ooc' : ''} ${isInputBlocked ? 'is-gated' : ''}`}
        >
          {composerMode === 'ooc' && (
            <div className="composer-ooc-strip">
              <span className="composer-ooc-tag">
                <IconQuestion size={12} />
                <span>场外提问模式（不推进场上时间）</span>
              </span>
              <button
                type="button"
                className="composer-ooc-exit"
                onClick={() => onModeChange('action')}
              >
                切回剧情行动
              </button>
            </div>
          )}

          <div className="composer-stationery-row">
            <textarea
              ref={textareaRef}
              className="composer-textarea"
              rows={1}
              value={draft}
              disabled={isInputBlocked}
              onChange={(e) => onDraftChange(e.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onKeyDown={handleKeyDown}
              onFocus={onInputFocus}
              placeholder={
                actionGateHint
                  ? actionGateHint
                  : isIntroBlocked
                    ? '开局前有疑问？可直接在此提问，或点上方「开始正篇」…'
                    : composerMode === 'ooc'
                      ? '向主持场外发问（如：旁人能听见吗 / 规则疑问）…'
                      : snapshot.pending_question
                        ? `回复${snapshot.pending_question.asker_display_name}…`
                        : '输入你的行动或对话，或直接点选上方建议…'
              }
              aria-label={isIntroBlocked || composerMode === 'ooc' ? '场外发问' : '行动与对白'}
            />

            <div className="composer-stationery-actions">
              <div className="ff-menu-wrap" ref={moreWrapRef}>
                <button
                  type="button"
                  className={`composer-more-btn ${moreOpen || ffOpen ? 'is-active' : ''}`}
                  disabled={busy}
                  onClick={() => {
                    if (ffOpen) {
                      setFfOpen(false);
                      setMoreOpen(false);
                    } else {
                      setMoreOpen((o) => !o);
                    }
                  }}
                  aria-expanded={moreOpen || ffOpen}
                  aria-label="更多操作"
                  title="更多操作（场外提问 / 快进 / 继续）"
                >
                  ⋯
                </button>

                {moreOpen && !ffOpen && (
                  <div className="composer-more-popover" role="menu" aria-label="更多操作">
                    <button
                      type="button"
                      role="menuitem"
                      className="composer-more-item"
                      onClick={() => {
                        setMoreOpen(false);
                        onModeChange(composerMode === 'ooc' ? 'action' : 'ooc');
                      }}
                    >
                      <span className="composer-more-item-main">
                        <IconQuestion size={13} />
                        <span>{composerMode === 'ooc' ? '切回剧情行动' : '场外提问'}</span>
                      </span>
                      <span className="composer-more-item-sub">
                        {composerMode === 'ooc' ? '正常推进剧情' : '不推进时间'}
                      </span>
                    </button>

                    {canFastForward && onFastForward && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-more-item"
                        disabled={busy}
                        onClick={() => {
                          setMoreOpen(false);
                          setFfOpen(true);
                        }}
                      >
                        <span className="composer-more-item-main">
                          <IconClock size={13} />
                          <span>快进剧情</span>
                        </span>
                        <span className="composer-more-item-sub">推进时间 ▸</span>
                      </button>
                    )}

                    {canContinue && (
                      <button
                        type="button"
                        role="menuitem"
                        className="composer-more-item"
                        disabled={busy}
                        onClick={() => {
                          setMoreOpen(false);
                          onContinue();
                        }}
                      >
                        <span className="composer-more-item-main">
                          <IconChevronRight size={13} />
                          <span>继续推进</span>
                        </span>
                        <span className="composer-more-item-sub">让对方接着说</span>
                      </button>
                    )}
                  </div>
                )}

                {ffOpen && onFastForward && (
                  <div className="ff-popover" role="menu" aria-label="选择推进时长或目标时点">
                    <div className="ff-preset-row">
                      {FAST_FORWARD_OPTIONS.map((opt) => (
                        <button
                          key={opt.minutes}
                          type="button"
                          role="menuitem"
                          className="ff-popover-item"
                          onClick={() => {
                            setFfOpen(false);
                            onFastForward(opt.minutes);
                          }}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <div className="ff-custom-section">
                      <label htmlFor="desktop-ff-until" className="ff-custom-label">
                        快进到指定时点（可选）
                      </label>
                      <div className="ff-custom-row">
                        <input
                          id="desktop-ff-until"
                          type="text"
                          className="ff-custom-input"
                          value={ffUntil}
                          maxLength={80}
                          onChange={(e) => setFfUntil(e.target.value)}
                          onCompositionStart={() => setFfComposing(true)}
                          onCompositionEnd={() => setFfComposing(false)}
                          onKeyDown={(e) => {
                            if (ffComposing || e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              submitCustomFastForward();
                            }
                          }}
                          placeholder="如：城门打开 / 天亮 / 听见她说话"
                        />
                        <button
                          type="button"
                          className="ff-custom-go"
                          disabled={busy || ffUntil.trim().length === 0}
                          onClick={submitCustomFastForward}
                        >
                          前往
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {busy ? (
                <button
                  type="button"
                  className="composer-send-btn"
                  style={{ background: 'var(--cinnabar)' }}
                  onClick={onStop}
                  aria-label="停止"
                >
                  <IconStop size={15} />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="composer-send-btn is-stationery-send"
                  disabled={isInputBlocked || draft.trim().length === 0}
                  onClick={onSend}
                  aria-label="发送"
                >
                  <IconSend size={14} />
                  <span>{composerMode === 'ooc' ? '发问' : '发送'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
