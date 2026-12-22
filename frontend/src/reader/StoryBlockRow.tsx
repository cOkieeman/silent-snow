import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { PendingDecision, StoryBlock } from '../contracts/public';
import { IconCheck, IconCopy, IconHistoryBack, IconRefresh } from '../design/icons';
import { CheckSlip } from './CheckSlip';
import { splitVoiceLines } from './hostVoice';

function hydrateDecisionFromResultBlock(block: StoryBlock): PendingDecision | null {
  if (block.decision_snapshot) return block.decision_snapshot;
  const text = block.text.trim();
  const match = text.match(
    /^(?:(.+?)\s+)?(\d+)\s*\+\s*(\d+)\s*=\s*(\d+)[，,]\s*难度\s*(\d+)[，,]\s*(成功|失败)[。.]?$/
  );
  if (!match) return null;
  const [, rawDisclosure, rawRollStr, bonusStr, totalStr, dcStr, outcomeStr] = match;
  const rawRoll = Number(rawRollStr);
  const bonus = Number(bonusStr);
  const total = Number(totalStr);
  const difficultyDc = Number(dcStr);
  if (
    !Number.isFinite(rawRoll) ||
    !Number.isFinite(bonus) ||
    !Number.isFinite(total) ||
    !Number.isFinite(difficultyDc)
  ) {
    return null;
  }
  const disclosure = rawDisclosure?.trim() || undefined;
  const isTutorial = Boolean(disclosure && /偷听教学|预设成功/.test(disclosure));
  return {
    decision_id: `hydrated_${block.block_id}`,
    turn_id: block.turn_id,
    status: 'resolved',
    action_summary: isTutorial ? '细听队伍中两人的谈话' : '掷骰检定',
    difficulty_dc: difficultyDc,
    specialty_key: null,
    specialty_label: bonus > 0 ? '本事加值' : null,
    bonus: bonus >= 2 ? 2 : 0,
    success_stakes: '',
    failure_stakes: '',
    allow_gm_roll: false,
    allow_player_self_roll: false,
    rule_ref: isTutorial ? '00§5.1' : '00§2.2—2.4',
    roll_source: isTutorial ? 'tutorial_scripted' : 'standard_random',
    source_disclosure: disclosure,
    raw_roll: rawRoll,
    total,
    succeeded: outcomeStr === '成功'
  };
}

export type BlockRevealPhase = 'immediate' | 'queued' | 'typing' | 'done';

export function isTypewriterProseBlock(block: StoryBlock): boolean {
  return block.kind === 'narration' || block.kind === 'dialogue' || block.kind === 'ending';
}

export function formatDialogueLine(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (/^[「『“"（(]/.test(trimmed)) return trimmed;
  return `「${trimmed}」`;
}

export interface TurnActionContext {
  turnId: string;
  copyText: string;
  nextActionSeedText?: string;
  canRewrite?: boolean;
}

interface StoryBlockRowProps {
  block: StoryBlock;
  hostLines?: ReadonlySet<number>;
  isFirstIntro: boolean;
  isFresh: boolean;
  typewriterReveal?: boolean;
  revealPhase?: BlockRevealPhase;
  visibleParagraphCount?: number;
  onRevealComplete?: (blockId: string) => void;
  busy: boolean;
  turnAction: TurnActionContext | null;
  onCopyTurn?: (text: string) => void;
  onRewriteLatest?: () => void;
  onBacktrackTurn?: (turnId: string, seedActionText?: string) => void;
}

/**
 * Memoized single story block row so scrolling, typing, and thinking timers
 * never re-render historical novel prose on long campaigns.
 *
 * v0.7.0 Typewriter Fix:
 * - Stores active RAF id + finished guard in refs so clicking to complete
 *   IMMEDIATELY cancels the RAF and never snaps text backwards on the next frame.
 * - Participates in coordinated sequential reveal across a turn's prose blocks.
 */
export const StoryBlockRow = memo(function StoryBlockRow({
  block,
  hostLines,
  isFirstIntro,
  isFresh,
  typewriterReveal = false,
  revealPhase,
  visibleParagraphCount,
  onRevealComplete,
  busy,
  turnAction,
  onCopyTurn,
  onRewriteLatest,
  onBacktrackTurn
}: StoryBlockRowProps) {
  const [copied, setCopied] = useState(false);
  const [confirmBacktrack, setConfirmBacktrack] = useState(false);
  const [touchSelected, setTouchSelected] = useState(false);

  const isProse = isTypewriterProseBlock(block);
  const effectivePhase: BlockRevealPhase =
    revealPhase ?? (typewriterReveal && isFresh && isProse ? 'typing' : 'immediate');
  const fullText = block.kind === 'dialogue' ? formatDialogueLine(block.text) : block.text;
  const [revealedCount, setRevealedCount] = useState<number>(() =>
    effectivePhase === 'typing' || effectivePhase === 'queued' ? 0 : fullText.length
  );

  const rafIdRef = useRef<number | null>(null);
  const finishedRef = useRef<boolean>(effectivePhase === 'immediate' || effectivePhase === 'done');
  const notifiedCompleteRef = useRef<boolean>(false);
  const onRevealCompleteRef = useRef(onRevealComplete);
  onRevealCompleteRef.current = onRevealComplete;

  const cancelActiveRaf = useCallback(() => {
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const notifyCompleteOnce = useCallback(() => {
    if (notifiedCompleteRef.current) return;
    notifiedCompleteRef.current = true;
    onRevealCompleteRef.current?.(block.block_id);
  }, [block.block_id]);

  const finishRevealNow = useCallback(() => {
    cancelActiveRaf();
    finishedRef.current = true;
    setRevealedCount(fullText.length);
    notifyCompleteOnce();
  }, [cancelActiveRaf, fullText.length, notifyCompleteOnce]);

  useEffect(() => {
    notifiedCompleteRef.current = false;
  }, [block.block_id]);

  useEffect(() => {
    cancelActiveRaf();

    if (effectivePhase === 'queued') {
      finishedRef.current = false;
      setRevealedCount(0);
      return;
    }

    if (effectivePhase !== 'typing' || fullText.length === 0) {
      finishedRef.current = true;
      setRevealedCount(fullText.length);
      notifyCompleteOnce();
      return;
    }

    finishedRef.current = false;
    setRevealedCount(0);
    const started = performance.now();
    // ~56 chars/sec (responsive & poetic, capped at ~2.6s per block)
    const charsPerSec = Math.max(54, fullText.length / 2.6);
    const step = (now: number) => {
      if (finishedRef.current) {
        rafIdRef.current = null;
        return;
      }
      const next = Math.min(fullText.length, Math.floor(((now - started) / 1000) * charsPerSec) + 2);
      setRevealedCount(next);
      if (next < fullText.length) {
        rafIdRef.current = window.requestAnimationFrame(step);
      } else {
        rafIdRef.current = null;
        finishedRef.current = true;
        notifyCompleteOnce();
      }
    };
    rafIdRef.current = window.requestAnimationFrame(step);
    return () => {
      cancelActiveRaf();
    };
  }, [effectivePhase, fullText, block.block_id, cancelActiveRaf, notifyCompleteOnce]);

  if (effectivePhase === 'queued') {
    return null;
  }

  const displayText =
    revealedCount >= fullText.length ? fullText : fullText.slice(0, revealedCount);

  const handleCopy = () => {
    if (!turnAction) return;
    onCopyTurn?.(turnAction.copyText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const renderContent = () => {
    if (block.kind === 'scene_break') {
      return (
        <div className="story-scene-break">
          <div className="story-scene-break-inner">
            <span className="story-scene-break-title">{block.text}</span>
            {block.scene_meta && (
              <span className="story-scene-break-meta tabular">
                {block.scene_meta.lunar_date} · {block.scene_meta.time_of_day} ·{' '}
                {block.scene_meta.location_label}
              </span>
            )}
          </div>
        </div>
      );
    }

    if (block.kind === 'intro_fixed') {
      const introParts = block.text
        .split(/\r?\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {introParts.map((part, pIdx) => (
            <div
              key={`${block.block_id}_${pIdx}`}
              className={`story-intro-block ${isFirstIntro && pIdx === 0 ? 'is-heading' : ''}`}
            >
              {part}
            </div>
          ))}
        </div>
      );
    }

    if (block.kind === 'narration') {
      // Use the completed line's voice from the first character of the reveal.
      const allParas = hostLines ? splitVoiceLines(displayText) : displayText
        .split(/\r?\n\s*\r?\n/)
        .map((p) => p.trim())
        .filter(Boolean);
      const isSteppedOpening = visibleParagraphCount !== undefined;
      const paras = isSteppedOpening
        ? allParas.slice(0, Math.max(1, visibleParagraphCount))
        : allParas;
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {paras.map((para, pIdx) => (
            <p
              key={`${block.block_id}_${pIdx}`}
              className={[
                'story-narration',
                hostLines?.has(pIdx) ? 'story-host-voice' : '',
                isSteppedOpening ? 'is-opening-step-para' : ''
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {para}
            </p>
          ))}
        </div>
      );
    }

    if (block.kind === 'dialogue') {
      const isActivelyRevealing =
        effectivePhase === 'typing' && revealedCount < fullText.length;
      return (
        <div className={`story-dialogue ${isActivelyRevealing ? 'is-revealing' : ''}`}>
          {block.speaker && (
            <div
              className={`story-speaker-line ${!block.speaker.identity_confirmed ? 'is-unconfirmed' : ''}`}
            >
              <span>{block.speaker.display_name}</span>
              {!block.speaker.identity_confirmed && (
                <span className="story-speaker-tag">未辨身份</span>
              )}
            </div>
          )}
          <p className="story-dialogue-text">{displayText}</p>
        </div>
      );
    }

    if (block.kind === 'player_action') {
      return (
        <div className="story-player-beat">
          <span className="story-player-label">方知宥</span>
          <p className="story-player-text">{block.text}</p>
        </div>
      );
    }

    if (block.kind === 'ooc_question' || block.kind === 'ooc_answer') {
      return (
        <div className="story-ooc-block">
          <span className="story-ooc-tag">
            {block.kind === 'ooc_question' ? '场外提问 · 不推时间' : '场外答复'}
          </span>
          <div className={block.kind === 'ooc_answer' ? 'story-host-voice' : undefined}>{block.text}</div>
        </div>
      );
    }

    if (block.kind === 'decision_proposal') {
      return <p className="story-narration story-host-voice">{block.text}</p>;
    }

    if (block.kind === 'decision_result') {
      const hydrated = hydrateDecisionFromResultBlock(block);
      if (hydrated) {
        return (
          <CheckSlip
            decision={hydrated}
            interactive={false}
            disabled={true}
            animateOnMount={isFresh}
          />
        );
      }
    }

    return <div className="story-system-notice">{block.text}</div>;
  };

  return (
    <div
      data-block-id={block.block_id}
      className={`story-block-wrap ${isFresh ? 'is-fresh' : ''} ${confirmBacktrack || touchSelected ? 'is-actions-pinned' : ''}`}
      onClick={(e) => {
        if (!finishedRef.current && revealedCount < fullText.length) {
          finishRevealNow();
          return;
        }
        if (!turnAction) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, textarea, input, a')) return;
        if (window.matchMedia('(hover: none)').matches) {
          setTouchSelected((prev) => !prev);
        }
      }}
    >
      {renderContent()}

      {turnAction && (
        <div className="turn-micro-bar" aria-label="该段快捷操作">
          <button
            type="button"
            className="turn-micro-btn"
            onClick={handleCopy}
            title="复制本轮文字"
          >
            {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>

          {turnAction.canRewrite && onRewriteLatest && (
            <button
              type="button"
              className="turn-micro-btn"
              disabled={busy}
              onClick={() => {
                setConfirmBacktrack(false);
                onRewriteLatest();
              }}
              title="不改你的输入，让主持重写这一轮回复"
            >
              <IconRefresh size={12} />
              <span>重写</span>
            </button>
          )}

          {onBacktrackTurn && (
            confirmBacktrack ? (
              <>
                <button
                  type="button"
                  className="turn-micro-btn is-danger"
                  disabled={busy}
                  onClick={() => {
                    setConfirmBacktrack(false);
                    onBacktrackTurn(turnAction.turnId, turnAction.nextActionSeedText);
                  }}
                >
                  确认回溯
                </button>
                <button
                  type="button"
                  className="turn-micro-btn"
                  onClick={() => setConfirmBacktrack(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <button
                type="button"
                className="turn-micro-btn"
                disabled={busy}
                onClick={() => setConfirmBacktrack(true)}
                title="退回到这一回合另开支线重走，并保留原进度"
              >
                <IconHistoryBack size={12} />
                <span>回溯</span>
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
});
