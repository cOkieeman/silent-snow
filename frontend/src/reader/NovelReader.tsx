import { AnimatePresence, motion } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  CandidateSummary,
  GenerationStage,
  PendingDecision,
  PlayerSnapshot,
  RuntimeErrorPayload,
  SpecialtyKey,
  StoryBlock
} from '../contracts/public';
import { IconChevronDown, IconEdit, IconRefresh, IconSeal } from '../design/icons';
import { pillPopVariants } from '../design/motion';
import type { PendingUserInput } from '../session/useGameSession';
import { CheckSlip } from './CheckSlip';
import { FateSlip } from './FateSlip';
import { hostVoiceLines } from './hostVoice';
import { InkThinkingStrip } from './InkThinkingStrip';
import { SpecialtyPicker } from './SpecialtyPicker';
import {
  isTypewriterProseBlock,
  StoryBlockRow,
  type BlockRevealPhase,
  type TurnActionContext
} from './StoryBlockRow';
import './reader.css';

export interface ReadingProgressSignal {
  routeKey: string;
  visibleBlockIds: string[];
  revealedBlockIds: string[];
  settledTurnId: string | null;
  isReadingHistory: boolean;
  isVisible: boolean;
}

const ENDING_OUTCOME_LABEL: Record<string, string> = {
  BE: '终章 · 悲剧结局',
  NE: '终章 · 常途结局',
  HE: '终章 · 圆满结局',
  PE: '终章 · 圆满真局',
  UNNAMED: '终章 · 未命名结局',
  OTHER: '终章'
};

const ENDING_PHASE_LABEL: Record<string, string> = {
  announced: '结局已落',
  reconciliation: '余话待答',
  afterword: '后记',
  finished: '全卷终'
};

interface NovelReaderProps {
  snapshot: PlayerSnapshot;
  blocks: StoryBlock[];
  busy: boolean;
  isVisible?: boolean;
  isGenerating?: boolean;
  generationStage?: GenerationStage | null;
  generationStartedAt?: number | null;
  syncing?: boolean;
  typewriterReveal?: boolean;
  fontSizePx?: number;
  lineHeight?: number;
  needsModelConfig?: boolean;
  turnError?: RuntimeErrorPayload | null;
  onOpenModelSettings?: () => void;
  pendingUserInput?: PendingUserInput | null;
  onConfirmIntro: () => void;
  onSelectSpecialty: (key: SpecialtyKey) => void;
  onConfirmGmRoll: () => void;
  onChooseSelfRoll?: () => void;
  onSubmitPlayerRoll: (rawRoll: number) => void;
  onCancelDecision: () => void;
  onAdoptCandidate: (candidateId: string) => void;
  onSyncArchive?: () => void;
  onStopGeneration?: () => void;
  onWaitThreshold?: (thresholdSec: 30 | 60 | 120) => void;
  onRetryTurn?: () => void;
  onRestoreInput?: () => void;
  onCopyText?: (text: string) => void;
  onRewriteLatest?: () => void;
  onContinueNarration?: () => void;
  onBacktrackTurn?: (turnId: string, seedActionText?: string) => void;
  onReadingBlockChange?: (blockId: string) => void;
  onReadingSignal?: (signal: ReadingProgressSignal) => void;
  onUserScrollDirection?: (scrollingUp: boolean) => void;
  onOpeningSteppingChange?: (stepping: boolean) => void;
}

export function NovelReader({
  snapshot,
  blocks: history,
  busy,
  isVisible = true,
  isGenerating = false,
  generationStage = null,
  generationStartedAt = null,
  syncing = false,
  typewriterReveal = false,
  fontSizePx = 17.5,
  lineHeight = 1.88,
  needsModelConfig = false,
  turnError = null,
  onOpenModelSettings,
  pendingUserInput = null,
  onConfirmIntro,
  onSelectSpecialty,
  onConfirmGmRoll,
  onChooseSelfRoll,
  onSubmitPlayerRoll,
  onCancelDecision,
  onAdoptCandidate,
  onSyncArchive,
  onStopGeneration,
  onWaitThreshold,
  onRetryTurn,
  onRestoreInput,
  onCopyText,
  onRewriteLatest,
  onContinueNarration,
  onBacktrackTurn,
  onReadingBlockChange,
  onReadingSignal,
  onUserScrollDirection,
  onOpeningSteppingChange
}: NovelReaderProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef(0);
  const anchorRef = useRef<{ blockId: string; offsetRatio: number } | null>(null);
  const wasAtBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const prevClientHeightRef = useRef(0);
  const wasVisibleRef = useRef(isVisible);
  const initializedRouteRef = useRef<string | null>(null);
  const wasIntroRef = useRef(false);
  const prevTailSigRef = useRef<string>('');
  const programmaticScrollRef = useRef(false);
  const cursorSaveTimerRef = useRef<number | null>(null);
  const seenTurnsRouteRef = useRef<string | null>(null);
  const seenTurnIdsRef = useRef<Set<string>>(new Set());
  const visibleSetRef = useRef<Set<string>>(new Set());
  const revealedSetRef = useRef<Set<string>>(new Set());
  const onReadingSignalRef = useRef(onReadingSignal);
  onReadingSignalRef.current = onReadingSignal;

  const [freshTurnId, setFreshTurnId] = useState<string | null>(null);
  const [freshRevealCursor, setFreshRevealCursor] = useState(0);
  const [settledTurnId, setSettledTurnId] = useState<string | null>(null);
  const [isReadingHistory, setIsReadingHistory] = useState(false);
  const [hasUnreadBelow, setHasUnreadBelow] = useState(false);

  const showThinking = isGenerating || Boolean(pendingUserInput);
  const routeKey = `${snapshot.campaign_id}:${snapshot.branch_id}`;
  const isIntroMode = snapshot.intro_pending ??
    (history.length > 0 && history.every((b) =>
      b.kind === 'intro_fixed' || b.kind === 'ooc_question' || b.kind === 'ooc_answer'
    ));
  // The engine archives the guide even when the player skips it.
  const blocks = useMemo(
    () => isIntroMode ? history : history.filter((b) => b.kind !== 'intro_fixed'),
    [history, isIntroMode]
  );
  const hostLines = useMemo(() => hostVoiceLines(blocks), [blocks]);
  const firstStoryBlock = blocks.find((b) =>
    !['intro_fixed', 'scene_break', 'ooc_question', 'ooc_answer'].includes(b.kind)
  );
  const opening = firstStoryBlock?.kind === 'narration' &&
    firstStoryBlock.turn_id === blocks[blocks.length - 1]?.turn_id &&
    history.some((b) => b.kind === 'intro_fixed') ? firstStoryBlock : null;
  const openingParagraphCount = useMemo(() => {
    if (!opening) return 0;
    return opening.text
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean).length;
  }, [opening]);
  const hasSteppedOpening = Boolean(opening && openingParagraphCount >= 2);
  const openingStorageKey = hasSteppedOpening && opening
    ? `xueluo_opening_reveal:${routeKey}:${opening.block_id}`
    : null;
  const [openingVisibleCount, setOpeningVisibleCount] = useState<number>(() => {
    if (!openingStorageKey) return 1;
    try {
      const saved = Number(window.localStorage.getItem(openingStorageKey));
      if (Number.isInteger(saved) && saved >= 1) {
        return Math.min(saved, openingParagraphCount);
      }
    } catch {
      // ignore storage errors
    }
    return 1;
  });

  useEffect(() => {
    if (!openingStorageKey) {
      setOpeningVisibleCount(1);
      return;
    }
    let next = 1;
    try {
      const saved = Number(window.localStorage.getItem(openingStorageKey));
      if (Number.isInteger(saved) && saved >= 1) {
        next = Math.min(saved, openingParagraphCount);
      }
    } catch {
      // ignore storage errors
    }
    setOpeningVisibleCount(next);
  }, [openingStorageKey, openingParagraphCount]);

  const isOpeningStepping = hasSteppedOpening && openingVisibleCount < openingParagraphCount;

  useEffect(() => {
    onOpeningSteppingChange?.(isOpeningStepping);
    return () => {
      onOpeningSteppingChange?.(false);
    };
  }, [isOpeningStepping, onOpeningSteppingChange]);

  const advanceOpeningParagraph = useCallback(() => {
    if (!hasSteppedOpening || !openingStorageKey) return;
    setOpeningVisibleCount((prev) => {
      if (prev >= openingParagraphCount) return prev;
      const next = Math.min(openingParagraphCount, prev + 1);
      try {
        window.localStorage.setItem(openingStorageKey, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
    window.requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  }, [hasSteppedOpening, openingStorageKey, openingParagraphCount]);

  useEffect(() => {
    if (!isOpeningStepping || !isVisible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, button, a, [contenteditable="true"], [role="dialog"]')) {
        return;
      }
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        advanceOpeningParagraph();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpeningStepping, isVisible, advanceOpeningParagraph]);

  const lastBlockId = blocks[blocks.length - 1]?.block_id ?? '';
  const tailSig = [
    lastBlockId,
    snapshot.pending_decision?.decision_id ?? '',
    snapshot.pending_fate?.decision_id ?? '',
    snapshot.needs_specialty_setup ? 'spec' : '',
    showThinking ? 'think' : ''
  ].join('|');

  // Synchronously detect a genuinely newly-arrived turn BEFORE first paint so
  // StoryBlockRow never mounts fresh prose blocks in `immediate` phase!
  let pendingNewTurnId: string | null = null;
  if (seenTurnsRouteRef.current === routeKey) {
    for (const b of blocks) {
      if (!seenTurnIdsRef.current.has(b.turn_id)) {
        pendingNewTurnId = b.turn_id;
      }
    }
  }
  const effectiveFreshTurnId = pendingNewTurnId ?? freshTurnId;
  const effectiveRevealCursor = pendingNewTurnId ? 0 : freshRevealCursor;

  const freshProseBlockIds = useMemo(() => {
    if (!effectiveFreshTurnId || !typewriterReveal) return [] as string[];
    return blocks
      .filter(
        (b) =>
          b.turn_id === effectiveFreshTurnId &&
          isTypewriterProseBlock(b) &&
          !(hasSteppedOpening && opening && b.block_id === opening.block_id)
      )
      .map((b) => b.block_id);
  }, [blocks, effectiveFreshTurnId, typewriterReveal, hasSteppedOpening, opening]);

  const emitReadingSignal = useCallback(
    (overrideHistory?: boolean) => {
      const cb = onReadingSignalRef.current;
      if (!cb) return;
      cb({
        routeKey,
        visibleBlockIds: [...visibleSetRef.current],
        revealedBlockIds: [...revealedSetRef.current],
        settledTurnId,
        isReadingHistory: overrideHistory ?? isReadingHistory,
        isVisible
      });
    },
    [routeKey, settledTurnId, isReadingHistory, isVisible]
  );

  // Identify genuinely newly-arrived turns on the active route for sequential reveal
  useEffect(() => {
    if (seenTurnsRouteRef.current !== routeKey) {
      seenTurnsRouteRef.current = routeKey;
      seenTurnIdsRef.current = new Set(blocks.map((b) => b.turn_id));
      revealedSetRef.current = new Set(blocks.map((b) => b.block_id));
      visibleSetRef.current = new Set();
      setFreshTurnId(null);
      setFreshRevealCursor(0);
      setHasUnreadBelow(false);
      setSettledTurnId(blocks[blocks.length - 1]?.turn_id ?? null);
      return;
    }
    let newest: string | null = null;
    for (const b of blocks) {
      if (!seenTurnIdsRef.current.has(b.turn_id)) {
        seenTurnIdsRef.current.add(b.turn_id);
        newest = b.turn_id;
      }
      if (b.turn_id !== newest && !typewriterReveal) {
        revealedSetRef.current.add(b.block_id);
      }
    }
    if (newest) {
      if (typewriterReveal) {
        setFreshTurnId(newest);
        setFreshRevealCursor(0);
      } else {
        for (const b of blocks) {
          revealedSetRef.current.add(b.block_id);
        }
        setFreshTurnId(newest);
        setSettledTurnId(newest);
        const timer = window.setTimeout(() => {
          setFreshTurnId((cur) => (cur === newest ? null : cur));
        }, 420);
        return () => window.clearTimeout(timer);
      }
    }
  }, [routeKey, blocks, typewriterReveal]);

  // If typewriter is switched off mid-turn, immediately settle the fresh turn
  useEffect(() => {
    if (!typewriterReveal && freshTurnId) {
      for (const b of blocks) {
        revealedSetRef.current.add(b.block_id);
      }
      setSettledTurnId(freshTurnId);
      setFreshTurnId(null);
      emitReadingSignal();
    }
  }, [typewriterReveal, freshTurnId, blocks, emitReadingSignal]);

  const handleBlockRevealComplete = useCallback(
    (blockId: string) => {
      revealedSetRef.current.add(blockId);
      const activeTurn = effectiveFreshTurnId;
      if (activeTurn && typewriterReveal && freshProseBlockIds.length > 0) {
        const idx = freshProseBlockIds.indexOf(blockId);
        if (idx >= 0) {
          if (idx + 1 < freshProseBlockIds.length) {
            setFreshRevealCursor((cur) => Math.max(cur, idx + 1));
          } else {
            setSettledTurnId(activeTurn);
            setFreshTurnId((cur) => (cur === activeTurn ? null : cur));
          }
        }
      } else if (activeTurn) {
        setSettledTurnId(activeTurn);
      }
      emitReadingSignal();
    },
    [effectiveFreshTurnId, typewriterReveal, freshProseBlockIds, emitReadingSignal]
  );

  // Track which blocks are actually inside the reader's visible reading zone
  useEffect(() => {
    const rootEl = viewportRef.current;
    if (!rootEl || !isVisible || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).getAttribute('data-block-id');
          if (!id) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.15) {
            if (!visibleSetRef.current.has(id)) {
              visibleSetRef.current.add(id);
              changed = true;
            }
          } else if (visibleSetRef.current.has(id)) {
            visibleSetRef.current.delete(id);
            changed = true;
          }
        }
        if (changed) {
          emitReadingSignal();
        }
      },
      { root: rootEl, threshold: [0.15, 0.5] }
    );
    const nodes = rootEl.querySelectorAll<HTMLElement>('[data-block-id]');
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, [isVisible, blocks.length, freshRevealCursor, routeKey, emitReadingSignal]);

  // Re-emit signal whenever visibility or history-reading state changes
  useEffect(() => {
    emitReadingSignal();
  }, [isVisible, isReadingHistory, settledTurnId, emitReadingSignal]);

  const captureReadingAnchor = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const nodes = el.querySelectorAll<HTMLElement>('[data-block-id]');
    const probeTop = el.scrollTop + 24;
    for (const node of nodes) {
      const top = node.offsetTop;
      const height = Math.max(1, node.offsetHeight);
      if (top + height >= probeTop) {
        const blockId = node.getAttribute('data-block-id');
        if (blockId) {
          anchorRef.current = {
            blockId,
            offsetRatio: Math.max(0, Math.min(1, (probeTop - top) / height))
          };
        }
        break;
      }
    }
  }, []);

  // Preserve exact reading sentence across font size / line-height changes
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el || !isVisible || wasAtBottomRef.current || !anchorRef.current) return;
    const { blockId, offsetRatio } = anchorRef.current;
    const target = el.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(blockId)}"]`);
    if (!target) return;
    programmaticScrollRef.current = true;
    el.scrollTop = Math.max(0, target.offsetTop + Math.round(target.offsetHeight * offsetRatio) - 24);
    savedScrollTopRef.current = el.scrollTop;
    lastScrollTopRef.current = el.scrollTop;
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, [fontSizePx, lineHeight, isVisible]);

  // Precompute inline turn action anchors (attached to the last prose/dialogue/player block of each turn)
  const canRegenerateLatest = snapshot.allowed_commands.includes('regenerate_latest');
  const turnActionByBlockId = useMemo(() => {
    const map = new Map<string, TurnActionContext>();
    const grouped = new Map<
      string,
      { lastBlockId: string; copyParts: string[]; playerActionText?: string }
    >();

    for (const b of blocks) {
      if (
        b.kind === 'narration' ||
        b.kind === 'dialogue' ||
        b.kind === 'player_action'
      ) {
        const line =
          b.kind === 'dialogue' && b.speaker
            ? `${b.speaker.display_name}：${b.text}`
            : b.kind === 'player_action'
              ? `方知宥：${b.text}`
              : b.text;
        const existing = grouped.get(b.turn_id);
        if (!existing) {
          grouped.set(b.turn_id, {
            lastBlockId: b.block_id,
            copyParts: [line],
            playerActionText: b.kind === 'player_action' ? b.text : undefined
          });
        } else {
          existing.lastBlockId = b.block_id;
          existing.copyParts.push(line);
          if (b.kind === 'player_action' && !existing.playerActionText) {
            existing.playerActionText = b.text;
          }
        }
      }
    }

    const entries = Array.from(grouped.entries());
    entries.forEach(([turnId, info], idx) => {
      const nextEntry = entries[idx + 1];
      const isLatestTurn = idx === entries.length - 1 && turnId === snapshot.current_turn_id;
      map.set(info.lastBlockId, {
        turnId,
        copyText: info.copyParts.join('\n'),
        nextActionSeedText: nextEntry?.[1].playerActionText,
        canRewrite: isLatestTurn && canRegenerateLatest
      });
    });
    return map;
  }, [blocks, snapshot.current_turn_id, canRegenerateLatest]);

  // 1. Instant, zero-animation scroll positioning on campaign/branch switch OR returning to Play tab
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const routeChanged = initializedRouteRef.current !== routeKey;
    const justBecameVisible = isVisible && !wasVisibleRef.current;
    wasVisibleRef.current = isVisible;

    if (!isVisible) return;

    const enteredStory = wasIntroRef.current && opening && !isIntroMode;
    wasIntroRef.current = isIntroMode;
    if (routeChanged || enteredStory) {
      initializedRouteRef.current = routeKey;
      prevTailSigRef.current = tailSig;
      programmaticScrollRef.current = true;

      const cursorBlockId = snapshot.reading_cursor?.block_id;
      const isMidHistoryCursor =
        Boolean(cursorBlockId) &&
        cursorBlockId !== lastBlockId &&
        blocks.some((b) => b.block_id === cursorBlockId);

      if (opening && (enteredStory || !isMidHistoryCursor)) {
        const target = el.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(opening.block_id)}"]`);
        el.scrollTop = target ? Math.max(0, target.offsetTop - parseFloat(getComputedStyle(el).paddingTop)) : 0;
      } else if (isIntroMode && blocks.every((b) => b.kind === 'intro_fixed') && !isMidHistoryCursor) {
        el.scrollTop = 0;
      } else if (isMidHistoryCursor && cursorBlockId) {
        const target = el.querySelector<HTMLElement>(
          `[data-block-id="${CSS.escape(cursorBlockId)}"]`
        );
        if (target) {
          el.scrollTop = Math.max(0, target.offsetTop - Math.round(el.clientHeight * 0.25));
        } else {
          el.scrollTop = el.scrollHeight;
        }
      } else {
        el.scrollTop = el.scrollHeight;
      }

      savedScrollTopRef.current = el.scrollTop;
      lastScrollTopRef.current = el.scrollTop;
      prevClientHeightRef.current = el.clientHeight;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      wasAtBottomRef.current = dist <= 24;
      setIsReadingHistory(dist > 140);
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
      return;
    }

    // Returning to Play tab from another tab / Gaze mode: restore EXACT position instantly with ZERO sweep!
    if (justBecameVisible) {
      programmaticScrollRef.current = true;
      el.scrollTop = wasAtBottomRef.current ? el.scrollHeight : savedScrollTopRef.current;
      savedScrollTopRef.current = el.scrollTop;
      lastScrollTopRef.current = el.scrollTop;
      prevClientHeightRef.current = el.clientHeight;
      prevTailSigRef.current = tailSig;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      wasAtBottomRef.current = dist <= 24;
      setIsReadingHistory(dist > 140);
      window.requestAnimationFrame(() => {
        programmaticScrollRef.current = false;
      });
    }
  }, [isVisible, routeKey, lastBlockId, blocks, snapshot.reading_cursor?.block_id, tailSig, isIntroMode, opening]);

  // 2. Gentle follow-scroll ONLY when genuinely new content arrives on the SAME visible route & user is at bottom
  useEffect(() => {
    if (!isVisible || initializedRouteRef.current !== routeKey) return;
    if (prevTailSigRef.current === tailSig) return;
    prevTailSigRef.current = tailSig;

    if (!isReadingHistory) {
      const el = viewportRef.current;
      if (!el) return;
      setHasUnreadBelow(false);
      programmaticScrollRef.current = true;
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      window.setTimeout(() => {
        if (viewportRef.current) {
          savedScrollTopRef.current = viewportRef.current.scrollTop;
          lastScrollTopRef.current = viewportRef.current.scrollTop;
        }
        programmaticScrollRef.current = false;
      }, 360);
    } else {
      setHasUnreadBelow(true);
    }
  }, [tailSig, isVisible, isReadingHistory, routeKey, freshRevealCursor]);

  // 3. Keep the latest dialogue pinned when the reader viewport resizes (e.g. Android soft keyboard open/close,
  // composer growing 1->3 lines, or expanding/collapsing history sheet) if the player was already at the bottom.
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    prevClientHeightRef.current = el.clientHeight;
    const ro = new ResizeObserver(() => {
      const nextH = el.clientHeight;
      const prevH = prevClientHeightRef.current;
      if (nextH <= 0 || nextH === prevH) return;
      prevClientHeightRef.current = nextH;
      if (isVisible && wasAtBottomRef.current) {
        programmaticScrollRef.current = true;
        el.scrollTop = el.scrollHeight;
        savedScrollTopRef.current = el.scrollTop;
        lastScrollTopRef.current = el.scrollTop;
        setIsReadingHistory(false);
        window.requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isVisible]);

  useEffect(() => {
    return () => {
      if (cursorSaveTimerRef.current !== null) {
        window.clearTimeout(cursorSaveTimerRef.current);
      }
    };
  }, []);

  const scheduleCursorSave = () => {
    if (!onReadingBlockChange) return;
    if (cursorSaveTimerRef.current !== null) {
      window.clearTimeout(cursorSaveTimerRef.current);
    }
    cursorSaveTimerRef.current = window.setTimeout(() => {
      const el = viewportRef.current;
      if (!el || !isVisible) return;
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 80 && lastBlockId) {
        onReadingBlockChange(lastBlockId);
        return;
      }
      const nodes = el.querySelectorAll<HTMLElement>('[data-block-id]');
      const viewBottom = el.scrollTop + el.clientHeight * 0.65;
      let chosen: string | null = null;
      for (const node of nodes) {
        if (node.offsetTop <= viewBottom) {
          chosen = node.getAttribute('data-block-id');
        } else {
          break;
        }
      }
      if (chosen) onReadingBlockChange(chosen);
    }, 450);
  };

  const handleScroll = () => {
    const el = viewportRef.current;
    if (!el || !isVisible) return;

    // Guard against container-resize scroll events (e.g. soft keyboard shrinking the reader)
    // falsely marking the player as scrolled up into history.
    if (prevClientHeightRef.current > 0 && el.clientHeight !== prevClientHeightRef.current) {
      prevClientHeightRef.current = el.clientHeight;
      if (wasAtBottomRef.current) {
        programmaticScrollRef.current = true;
        el.scrollTop = el.scrollHeight;
        savedScrollTopRef.current = el.scrollTop;
        lastScrollTopRef.current = el.scrollTop;
        setIsReadingHistory(false);
        window.requestAnimationFrame(() => {
          programmaticScrollRef.current = false;
        });
        return;
      }
    }

    savedScrollTopRef.current = el.scrollTop;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    wasAtBottomRef.current = distanceToBottom <= 24;
    const nowReadingHistory = distanceToBottom > 140;
    setIsReadingHistory(nowReadingHistory);
    if (!nowReadingHistory) {
      setHasUnreadBelow(false);
      anchorRef.current = null;
    } else {
      captureReadingAnchor();
    }

    if (programmaticScrollRef.current) {
      lastScrollTopRef.current = el.scrollTop;
      return;
    }

    const delta = el.scrollTop - lastScrollTopRef.current;
    if (Math.abs(delta) > 22 && onUserScrollDirection) {
      onUserScrollDirection(delta < 0 && el.scrollTop > 40);
      lastScrollTopRef.current = el.scrollTop;
    }
    scheduleCursorSave();
  };

  const jumpToLatest = () => {
    // The smooth scroll suppresses cursor writes. Save the explicit destination
    // now, before a pending history save can restore the old paragraph.
    if (cursorSaveTimerRef.current !== null) {
      window.clearTimeout(cursorSaveTimerRef.current);
      cursorSaveTimerRef.current = null;
    }
    if (lastBlockId) onReadingBlockChange?.(lastBlockId);
    setIsReadingHistory(false);
    setHasUnreadBelow(false);
    anchorRef.current = null;
    programmaticScrollRef.current = true;
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    window.setTimeout(() => {
      if (viewportRef.current) {
        savedScrollTopRef.current = viewportRef.current.scrollTop;
        lastScrollTopRef.current = viewportRef.current.scrollTop;
      }
      programmaticScrollRef.current = false;
    }, 360);
  };

  const handleCopyTurn = useCallback(
    (text: string) => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(text).catch(() => undefined);
      }
      onCopyText?.(text);
    },
    [onCopyText]
  );

  const pendingDecision: PendingDecision | null = snapshot.pending_decision;
  const candidates: CandidateSummary[] = snapshot.latest_candidates ?? [];
  const tailBlock = blocks[blocks.length - 1];
  const pendingAlreadyInBlocks =
    Boolean(pendingUserInput) &&
    Boolean(tailBlock) &&
    (tailBlock.kind === 'player_action' || tailBlock.kind === 'ooc_question') &&
    tailBlock.text.trim() === pendingUserInput?.text.trim();
  const showTurnRecovery =
    !showThinking && (snapshot.turn_phase === 'failed' || snapshot.turn_phase === 'stopped');

  return (
    <div
      ref={viewportRef}
      className={`reader-viewport mac-scroll ${isOpeningStepping ? 'is-opening-stepping' : ''}`}
      onScroll={handleScroll}
      onClick={(e) => {
        if (!isOpeningStepping) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, textarea, input, a')) return;
        const selection = window.getSelection?.();
        if (selection && selection.toString().length > 0) return;
        advanceOpeningParagraph();
      }}
      aria-label="正文阅读流"
    >
      <div className="reader-column">
        {blocks.map((block, index) => {
          const isSteppedOpeningBlock = Boolean(
            hasSteppedOpening && opening && block.block_id === opening.block_id
          );
          let revealPhase: BlockRevealPhase = 'immediate';
          if (
            !isSteppedOpeningBlock &&
            typewriterReveal &&
            effectiveFreshTurnId !== null &&
            block.turn_id === effectiveFreshTurnId &&
            isTypewriterProseBlock(block)
          ) {
            const freshIdx = freshProseBlockIds.indexOf(block.block_id);
            if (freshIdx >= 0) {
              if (
                !pendingNewTurnId &&
                (freshIdx < effectiveRevealCursor || revealedSetRef.current.has(block.block_id))
              ) {
                revealPhase = 'done';
              } else if (freshIdx === effectiveRevealCursor) {
                revealPhase = 'typing';
              } else {
                revealPhase = 'queued';
              }
            }
          }
          return (
            <StoryBlockRow
              key={block.block_id}
              block={block}
              hostLines={hostLines.get(block.block_id)}
              isFirstIntro={index === 0}
              isFresh={effectiveFreshTurnId !== null && block.turn_id === effectiveFreshTurnId}
              typewriterReveal={isSteppedOpeningBlock ? false : typewriterReveal}
              revealPhase={revealPhase}
              visibleParagraphCount={isSteppedOpeningBlock ? openingVisibleCount : undefined}
              onRevealComplete={handleBlockRevealComplete}
              busy={busy}
              turnAction={
                !isIntroMode && !showThinking && !(isSteppedOpeningBlock && isOpeningStepping)
                  ? (turnActionByBlockId.get(block.block_id) ?? null)
                  : null
              }
              onCopyTurn={handleCopyTurn}
              onRewriteLatest={onRewriteLatest}
              onBacktrackTurn={onBacktrackTurn}
            />
          );
        })}

        {isOpeningStepping && (
          <div className="opening-step-bar">
            <button
              type="button"
              className="opening-step-btn"
              onClick={(e) => {
                e.stopPropagation();
                advanceOpeningParagraph();
              }}
            >
              <span>轻触继续</span>
              <span className="opening-step-progress tabular">
                {openingVisibleCount} / {openingParagraphCount}
              </span>
            </button>
          </div>
        )}

        {/* Optimistic player beat while real LLM turn is generating */}
        {pendingUserInput && !pendingAlreadyInBlocks && (
          pendingUserInput.mode === 'ooc' ? (
            <div className="story-ooc-block">
              <span className="story-ooc-tag">场外提问 · 不推时间</span>
              <div>{pendingUserInput.text}</div>
            </div>
          ) : (
            <div className="story-player-beat">
              <span className="story-player-label">方知宥</span>
              <p className="story-player-text">{pendingUserInput.text}</p>
            </div>
          )
        )}

        {/* Self-contained Ink-Thinking Indicator (timer isolated from reader blocks) */}
        {showThinking && (
          <InkThinkingStrip
            startedAt={generationStartedAt ?? pendingUserInput?.startedAt}
            stage={generationStage}
            syncing={syncing}
            onSyncArchive={onSyncArchive}
            onStopGeneration={onStopGeneration}
            onWaitThreshold={onWaitThreshold}
          />
        )}

        {/* Zero-barrier onboarding card when using local engine without an API key or built-in model */}
        {needsModelConfig && !showThinking && onOpenModelSettings && (
          <div className="turn-recovery-bar" role="note">
            <span>还没配置 AI 线路（API Key 只存在本机），配好就能开始玩。</span>
            <div className="turn-recovery-actions">
              <button
                type="button"
                className="btn btn-primary"
                style={{ minHeight: 30, padding: '0 12px', fontSize: 12.5 }}
                onClick={onOpenModelSettings}
              >
                去设置 AI 线路
              </button>
            </div>
          </div>
        )}

        {/* Inline recovery bar when a real LLM turn failed or was stopped */}
        {showTurnRecovery && (onRetryTurn || onRestoreInput) && (
          <div className="turn-recovery-bar" role="status">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>
                {snapshot.turn_phase === 'stopped' ? '本轮生成已中止' : '这一轮生成失败'}
              </span>
              {snapshot.turn_phase === 'failed' && (
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)', fontWeight: 400 }}>
                  {turnError?.error_code === 'INVALID_PROPOSAL'
                    ? 'AI 回复格式没通过检查，可以直接点「重试本轮」，或换种说法再发。'
                    : turnError?.error_code === 'MODEL_NETWORK_ERROR'
                      ? '连接超时或网络波动，请点「重试本轮」，或在设置里检查、切换 AI 线路。'
                      : turnError?.message || '请点「重试本轮」或改写后重发。'}
                </span>
              )}
            </div>
            <div className="turn-recovery-actions">
              {onRestoreInput && snapshot.allowed_commands.includes('player_action') && (
                <button
                  type="button"
                  className="btn btn-subtle"
                  style={{ minHeight: 30, padding: '0 10px', fontSize: 12.5 }}
                  disabled={busy}
                  onClick={onRestoreInput}
                >
                  <IconEdit size={13} />
                  <span>改写重发</span>
                </button>
              )}
              {onRetryTurn && (
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={{ minHeight: 30, padding: '0 12px', fontSize: 12.5 }}
                  disabled={busy}
                  onClick={onRetryTurn}
                >
                  <IconRefresh size={13} />
                  <span>重试本轮</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Intro confirm action (merged single button + free pre-game Q&A open in composer) */}
        {isIntroMode && (
          <div className="intro-action-row">
            <button
              type="button"
              className="btn btn-cinnabar"
              disabled={busy}
              onClick={onConfirmIntro}
            >
              开始正篇
            </button>
            <span className="intro-qa-hint">开局前如有疑问，可直接在下方输入框提问</span>
          </div>
        )}

        {/* First-check Specialty Picker (§0.3) */}
        {snapshot.needs_specialty_setup && (
          <SpecialtyPicker
            disabled={busy}
            onSelect={onSelectSpecialty}
            onCancel={onCancelDecision}
          />
        )}

        {/* Interactive Check Confirmation Slip (only shown after specialty setup if needed) */}
        {!snapshot.needs_specialty_setup && pendingDecision && (
          <CheckSlip
            decision={pendingDecision}
            interactive={true}
            disabled={busy}
            onConfirmGmRoll={onConfirmGmRoll}
            onChooseSelfRoll={onChooseSelfRoll}
            onSubmitPlayerRoll={onSubmitPlayerRoll}
            onCancel={onCancelDecision}
          />
        )}

        {/* Interactive Fate Dice Slip ("这一下，看运气。") */}
        {!snapshot.needs_specialty_setup && !pendingDecision && snapshot.pending_fate && (
          <FateSlip
            fate={snapshot.pending_fate}
            disabled={busy}
            onConfirmGmRoll={onConfirmGmRoll}
            onChooseSelfRoll={onChooseSelfRoll}
            onSubmitPlayerRoll={onSubmitPlayerRoll}
          />
        )}

        {/* Classical Ending Seal when campaign reaches an ending */}
        {snapshot.ending && (
          <div className="ending-seal-banner" role="status">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <IconSeal size={15} />
              <strong>{ENDING_OUTCOME_LABEL[snapshot.ending.outcome] ?? '终章'}</strong>
            </span>
            <span className="ending-seal-right">
              <span className="ending-seal-phase">
                {ENDING_PHASE_LABEL[snapshot.ending.phase] ?? ''}
              </span>
              {snapshot.ending.phase === 'afterword' &&
                snapshot.allowed_commands.includes('continue_narration') &&
                onContinueNarration && (
                  <button
                    type="button"
                    className="ending-afterword-btn"
                    disabled={busy}
                    onClick={onContinueNarration}
                  >
                    续读后记
                  </button>
                )}
            </span>
          </div>
        )}

        {/* Latest-turn candidate switcher (R10) */}
        {candidates.length > 1 && (
          <div className="candidate-bar" aria-label="候选版本">
            <span>候选版本（共 {candidates.length} 稿）</span>
            <div className="candidate-pills">
              {candidates.map((cand, idx) => (
                <button
                  key={cand.candidate_id}
                  type="button"
                  className={`candidate-pill ${cand.is_adopted ? 'is-active' : ''}`}
                  disabled={busy || cand.is_adopted}
                  onClick={() => onAdoptCandidate(cand.candidate_id)}
                >
                  版本 {idx + 1}
                </button>
              ))}
            </div>
          </div>
        )}

        <AnimatePresence>
          {isReadingHistory && (
            <motion.button
              type="button"
              className="reader-jump-latest"
              variants={pillPopVariants}
              initial="hidden"
              animate="visible"
              exit="exit"
              onClick={jumpToLatest}
            >
              <IconChevronDown size={14} />
              <span>{hasUnreadBelow ? '回到当前段落 · 有新文' : '回到当前段落'}</span>
            </motion.button>
          )}
        </AnimatePresence>

        <div ref={endRef} style={{ height: 4 }} />
      </div>
    </div>
  );
}
