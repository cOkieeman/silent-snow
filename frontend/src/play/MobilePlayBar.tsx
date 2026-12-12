import { useEffect, useRef, useState } from 'react';
import type { PlayerSnapshot, RuntimeErrorPayload, StoryBlock } from '../contracts/public';
import {
  IconBookOpen,
  IconClock,
  IconClose,
  IconPlus,
  IconSend,
  IconStop,
  IconUserNote
} from '../design/icons';
import { ComposerModes } from './ComposerModes';
import { FastForwardPanel } from './FastForwardPanel';
import { ConflictBanner } from './ConflictBanner';
import {
  deriveComposerGateState,
  getSuggestedActions,
  isSafeComposerEnterSubmit
} from './composerRules';
import { dismissKeyboard, triggerHaptic } from '../platform/bridge';
import './play.css';

interface MobilePlayBarProps {
  snapshot: PlayerSnapshot;
  latestBlock?: StoryBlock;
  draft: string;
  composerMode: 'action' | 'ooc';
  busy: boolean;
  errorBanner: RuntimeErrorPayload | null;
  focusSeq?: number;
  variant?: 'overlay' | 'paper';
  onDraftChange: (v: string) => void;
  onModeChange: (m: 'action' | 'ooc') => void;
  onSend: () => void;
  onQuickAction: (text: string) => void;
  onContinue: () => void;
  onFastForward: (minutes: number, until?: string) => void;
  onStop: () => void;
  onOpenStatus: () => void;
  onSyncConflict: () => void;
  onRetryOperation: () => void;
  onOpenModelSettings: () => void;
  onDismissError: () => void;
  showQuickPrompts?: boolean;
}

export function MobilePlayBar({
  snapshot,
  latestBlock,
  draft,
  composerMode,
  busy,
  errorBanner,
  focusSeq = 0,
  variant = 'overlay',
  onDraftChange,
  onModeChange,
  onSend,
  onQuickAction,
  onContinue,
  onFastForward,
  onStop,
  onOpenStatus,
  onSyncConflict,
  onRetryOperation,
  onOpenModelSettings,
  onDismissError,
  showQuickPrompts = false
}: MobilePlayBarProps) {
  const [composing, setComposing] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [ffExpanded, setFfExpanded] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(84, Math.max(44, el.scrollHeight))}px`;
  }, [draft]);

  useEffect(() => {
    if (focusSeq <= 0) return;
    const el = textareaRef.current;
    if (!el || el.disabled) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [focusSeq]);

  // Close tools popover when clicking outside
  useEffect(() => {
    if (!toolsOpen) return;
    const onDown = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest('.mobile-tools-panel, .mobile-bar-plus')) {
        setToolsOpen(false);
        setFfExpanded(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [toolsOpen]);

  const {
    isIntroBlocked,
    canAsk,
    placeholder,
    submitLabel,
    canContinue,
    canFastForward,
    actionGateHint,
    softRecoveryHint,
    isInputBlocked
  } = deriveComposerGateState(snapshot, composerMode, draft, true);
  const quickPrompts = getSuggestedActions(snapshot, showQuickPrompts, latestBlock);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isSafeComposerEnterSubmit(e, composing)) {
      e.preventDefault();
      if (!isInputBlocked && draft.trim().length > 0 && !busy) {
        onSend();
        dismissKeyboard();
      }
    }
  };

  return (
    <div className={`mobile-play-bar is-${variant}`}>
      <ConflictBanner
        error={errorBanner}
        onSync={onSyncConflict}
        onRetrySameOperation={onRetryOperation}
        onOpenModelSettings={onOpenModelSettings}
        onDismiss={onDismissError}
      />

      {/* Only show gate hints when action is blocked or failed turn awaits retry/edit */}
      {(actionGateHint || softRecoveryHint) && !errorBanner && !busy && (
        <div className="mobile-bar-notice is-gate" role="status">
          <span>{actionGateHint ?? softRecoveryHint}</span>
        </div>
      )}

      {!isIntroBlocked && (
        <ComposerModes
          key={snapshot.current_turn_id}
          mode={composerMode}
          busy={busy}
          canAsk={canAsk}
          hasDraft={draft.length > 0}
          suggestions={isInputBlocked ? [] : quickPrompts}
          inputRef={textareaRef}
          onModeChange={onModeChange}
          onQuickAction={onQuickAction}
        />
      )}

      {/* Expandable `+` Action Panel */}
      {toolsOpen && (
        <div className="mobile-tools-panel" role="group" aria-label="更多操作">
          <div className="mobile-tools-grid">
            <button
              type="button"
              className="mobile-tool-tile"
              disabled={busy || !canContinue}
              onClick={() => {
                setToolsOpen(false);
                setFfExpanded(false);
                onContinue();
              }}
            >
              <IconBookOpen size={17} />
              <span>继续推进</span>
            </button>

            <button
              type="button"
              className={`mobile-tool-tile ${ffExpanded ? 'is-active' : ''}`}
              disabled={busy || !canFastForward}
              onClick={() => setFfExpanded((v) => !v)}
            >
              <IconClock size={17} />
              <span>推进时间</span>
            </button>

            <button
              type="button"
              className="mobile-tool-tile"
              onClick={() => {
                setToolsOpen(false);
                setFfExpanded(false);
                onOpenStatus();
              }}
            >
              <IconUserNote size={17} />
              <span>方知宥近况</span>
            </button>
          </div>

          {ffExpanded && canFastForward && (
            <FastForwardPanel
              key={snapshot.current_turn_id}
              scene={snapshot.scene}
              busy={busy}
              onWait={(minutes, until) => {
                setToolsOpen(false);
                setFfExpanded(false);
                dismissKeyboard();
                onFastForward(minutes, until);
              }}
            />
          )}
        </div>
      )}

      <div
        className={`mobile-bar-row ${composerMode === 'ooc' ? 'is-ooc' : ''} ${
          snapshot.pending_question && !isInputBlocked && composerMode === 'action' ? 'is-awaiting' : ''
        } ${isInputBlocked ? 'is-gated' : ''}`}
      >
        {snapshot.pending_question && !isInputBlocked && composerMode === 'action' && (
          <span
            className="mobile-awaiting-dot"
            title={`${snapshot.pending_question.asker_display_name}正在等你回答`}
            aria-label={`${snapshot.pending_question.asker_display_name}正在等你回答`}
          />
        )}

        <textarea
          ref={textareaRef}
          className="mobile-bar-input"
          rows={1}
          value={draft}
          disabled={isInputBlocked}
          onChange={(e) => onDraftChange(e.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            setToolsOpen(false);
            setFfExpanded(false);
          }}
          readOnly={busy}
          placeholder={placeholder}
          aria-label={isIntroBlocked || composerMode === 'ooc' ? '场外发问' : '行动与对白'}
        />

        <button
          type="button"
          className={`mobile-bar-plus ${toolsOpen ? 'is-open' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            triggerHaptic('light');
            if (!toolsOpen) dismissKeyboard();
            setToolsOpen((v) => !v);
            setFfExpanded(false);
          }}
          aria-expanded={toolsOpen}
          aria-label="更多操作"
        >
          {toolsOpen ? <IconClose size={17} /> : <IconPlus size={18} />}
        </button>

        {busy ? (
          <button
            type="button"
            className="mobile-bar-send is-stop"
            onClick={onStop}
            aria-label="停止生成"
          >
            <span>停止</span>
            <IconStop size={18} />
          </button>
        ) : (
          <button
            type="button"
            className="mobile-bar-send"
            disabled={composing || isInputBlocked || draft.trim().length === 0}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              triggerHaptic('light');
              onSend();
              dismissKeyboard();
            }}
            aria-label={submitLabel === '开始' ? '开始' : submitLabel === '提问' ? '发送场外提问' : '发送行动'}
          >
            <span>{submitLabel}</span>
            <IconSend size={18} />
          </button>
        )}
      </div>
    </div>
  );
}
