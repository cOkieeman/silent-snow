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
  onRetryTurn?: () => void;
  onRestoreInput?: () => void;
  onCopyText?: (text: string) => void;
  onRewriteLatest?: () => void;
  onContinueNarration?: () => void;
  onBacktrackTurn?: (turnId: string, seedActionText?: string) => void;
  onReadingBlockChange?: (blockId: string, blockOffset: number) => void;
  onReadingSignal?: (signal: ReadingProgressSignal) => void;
  onUserScrollDirection?: (scrollingUp: boolean) => void;
}

// A resolved die can also occur inside an old story block. Only the direct
// children of the column are actionable prompts for the current turn.
function activePrompt(el: HTMLElement) {
  return el.querySelector<HTMLElement>('.reader-column > .specialty-panel, .reader-column > .check-slip');
}

function readingTop(el: HTMLElement, node: HTMLElement) {
  const padding = parseFloat(getComputedStyle(el).paddingTop);
  // On a continuation the preceding block may end closer than the page margin.
  const gap = node.previousElementSibling && node.parentElement
    ? parseFloat(getComputedStyle(node.parentElement).rowGap) || 0
    : padding;
  return Math.max(0, node.offsetTop - Math.round(Math.min(padding, gap)));
}

function firstReply(blocks: StoryBlock[], previousId?: string) {
  const previousIndex = previousId ? blocks.findIndex((b) => b.block_id === previousId) : -1;
  const latest = blocks[blocks.length - 1];
  // A regenerated candidate can replace the previous tail entirely.
  const incoming = previousIndex >= 0
    ? blocks.slice(previousIndex + 1)
    : blocks.filter((b) => b.turn_id === latest?.turn_id);
  return incoming.find((b) => b.kind !== 'player_action' && b.kind !== 'ooc_question') ?? latest;
}

export function NovelReader({
  snapshot,
  blocks: history,
  busy,
  isVisible = true,
  isGenerating = false,
  generationStage = null,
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
  onRetryTurn,
  onRestoreInput,
  onCopyText,
  onRewriteLatest,
  onContinueNarration,
  onBacktrackTurn,
  onReadingBlockChange,
  onReadingSignal,
  onUserScrollDirection
}: NovelReaderProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const savedScrollTopRef = useRef(0);
  const anchorRef = useRef<{ blockId: string; offsetRatio: number } | null>(null);
  const wasAtBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const prevClientHeightRef = useRef(0);
  const wasVisibleRef = useRef(isVisible);
  const initializedRouteRef = useRef<string | null>(null);
  const wasIntroRef = useRef(false);
  const previousTail = useRef<{ blockId: string; prompt: string; thinking: boolean } | null>(null);
  const arrivalRef = useRef<HTMLElement | null>(null);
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
  const [readingArrival, setReadingArrival] = useState(false);

  const showThinking = isGenerating || Boolean(pendingUserInput);
  const routeKey = `${snapshot.campaign_id}:${snapshot.branch_id}`;
  const isIntroMode =
    snapshot.intro_pending ??
    (history.length > 0 &&
      history.every((b) => ['intro_fixed', 'ooc_question', 'ooc_answer'].includes(b.kind)));
  // The local engine records the guide even on skip_intro. Leave it in the archive,
  // but don't let its final line appear above the first page of the novel.
  const blocks = useMemo(
    () => isIntroMode ? history : history.filter((b) => b.kind !== 'intro_fixed'),
    [history, isIntroMode]
  );
  const lastBlockId = blocks[blocks.length - 1]?.block_id ?? '';
  // The engine emits one long opening block. Fixtures can split the opening into paragraphs.
  const opening = useMemo(() => {
    const firstSceneBlock = blocks.find(
      (b) => !['intro_fixed', 'ooc_question', 'ooc_answer', 'scene_break'].includes(b.kind)
    );
    return firstSceneBlock?.kind === 'narration' ? firstSceneBlock : null;
  }, [blocks]);
  const readingOpening = Boolean(opening && opening.turn_id === blocks[blocks.length - 1]?.turn_id);
  const readingIntro = isIntroMode && blocks.every((b) => b.kind === 'intro_fixed');
  const promptKey = snapshot.needs_specialty_setup
    ? 'specialty'
    : snapshot.pending_decision?.decision_id ?? snapshot.pending_fate?.decision_id ?? '';
  const tail = useMemo(() => ({ blockId: lastBlockId, prompt: promptKey, thinking: showThinking }),
    [lastBlockId, promptKey, showThinking]);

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
      .filter((b) => b.turn_id === effectiveFreshTurnId && isTypewriterProseBlock(b))
      .map((b) => b.block_id);
  }, [blocks, effectiveFreshTurnId, typewriterReveal]);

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
    anchorRef.current = null;
    const probeTop = el.scrollTop + Math.round(parseFloat(getComputedStyle(el).paddingTop));
    for (const node of nodes) {
      const top = node.offsetTop;
      const height = Math.max(1, node.offsetHeight);
      if (top + height >= probeTop) {
        const blockId = node.getAttribute('data-block-id');
        if (blockId) {
          anchorRef.current = {
            blockId,
            offsetRatio: Math.max(0, Math.min(1, (el.scrollTop - readingTop(el, node)) / height))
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
    el.scrollTop = readingTop(el, target) + Math.round(target.offsetHeight * offsetRatio);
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

  // First reading starts at the first line. On return the device's cursor takes
  // precedence, including its position within a long single-block introduction.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    const justBecameVisible = isVisible && !wasVisibleRef.current;
    wasVisibleRef.current = isVisible;
    if (!el || !isVisible || !blocks.length) return;

    const routeChanged = initializedRouteRef.current !== routeKey;
    const enteredStory = !routeChanged && wasIntroRef.current && !isIntroMode && readingOpening;
    wasIntroRef.current = isIntroMode;
    if (!routeChanged && !justBecameVisible && !enteredStory) return;

    initializedRouteRef.current = routeKey;
    previousTail.current = tail;
    programmaticScrollRef.current = true;
    const position = (id: string, ratio = 0) => {
      const node = el.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(id)}"]`);
      if (!node) return 0;
      return readingTop(el, node) + Math.round(node.offsetHeight * ratio);
    };

    if (!routeChanged && !enteredStory) {
      // Returning from another tab or an unobstructed view of the stage.
      el.scrollTop = wasAtBottomRef.current ? el.scrollHeight : savedScrollTopRef.current;
    } else {
      anchorRef.current = null;
      const prompt = activePrompt(el);
      arrivalRef.current = prompt;
      const cursor = snapshot.reading_cursor;
      const saved = blocks.find((b) => b.block_id === cursor?.block_id);
      const offset = cursor?.block_offset ?? 0;
      if (enteredStory && opening) {
        if (cursorSaveTimerRef.current !== null) window.clearTimeout(cursorSaveTimerRef.current);
        el.scrollTop = position(opening.block_id);
        onReadingBlockChange?.(opening.block_id, 0);
      } else if (saved) {
        const atEnd = saved.block_id === lastBlockId && offset >= saved.text.length;
        if (!prompt && saved.turn_id === blocks[blocks.length - 1]?.turn_id) {
          const first = firstReply(blocks);
          if (first) arrivalRef.current = el.querySelector(`[data-block-id="${CSS.escape(first.block_id)}"]`);
        }
        el.scrollTop = atEnd
          ? (prompt ? readingTop(el, prompt) : el.scrollHeight)
          : position(saved.block_id, offset / Math.max(1, saved.text.length));
      } else if (prompt) {
        el.scrollTop = readingTop(el, prompt);
      } else if (readingIntro) {
        el.scrollTop = 0;
      } else if (readingOpening && opening) {
        el.scrollTop = position(opening.block_id);
      } else {
        // Old campaigns without a reading cursor should still open at their latest turn.
        el.scrollTop = el.scrollHeight;
      }
    }

    savedScrollTopRef.current = el.scrollTop;
    lastScrollTopRef.current = el.scrollTop;
    prevClientHeightRef.current = el.clientHeight;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    wasAtBottomRef.current = dist <= 24;
    setIsReadingHistory(dist > 140);
    setHasUnreadBelow(false);
    setReadingArrival(Boolean(arrivalRef.current && el.scrollTop + 24 >= readingTop(el, arrivalRef.current)));
    if (!wasAtBottomRef.current) captureReadingAnchor();
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, [isVisible, routeKey, lastBlockId, blocks, snapshot.reading_cursor, tail,
      isIntroMode, readingIntro, readingOpening, opening, onReadingBlockChange, captureReadingAnchor]);

  // Follow a new reply only if the player was at the bottom before it arrived.
  // The larger threshold for displaying the jump control must not control auto-scroll.
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el || !isVisible || initializedRouteRef.current !== routeKey) return;
    const previous = previousTail.current;
    if (previous === tail) return;
    previousTail.current = tail;
    const newText = Boolean(previous && previous.blockId !== lastBlockId && lastBlockId);
    const newPrompt = Boolean(promptKey && promptKey !== previous?.prompt);
    const reply = newText && previous ? firstReply(blocks, previous.blockId) : null;
    const prompt = promptKey ? activePrompt(el) : null;
    const start = prompt ?? (reply
      ? el.querySelector<HTMLElement>(`[data-block-id="${CSS.escape(reply.block_id)}"]`)
      : null);
    if (!wasAtBottomRef.current) {
      // Pending input, the waiting strip and an error/retry are not new prose.
      if (newText || newPrompt) {
        arrivalRef.current = start;
        setReadingArrival(false);
        setHasUnreadBelow(newText);
        setIsReadingHistory(el.scrollHeight - el.scrollTop - el.clientHeight > 24);
      }
      return;
    }

    setHasUnreadBelow(false);
    programmaticScrollRef.current = true;
    // The browser clamps scrollTop at the bottom for a short reply. For a long
    // reply (or a multi-page chooser) it leaves the first new line in view.
    el.scrollTop = start ? readingTop(el, start) : el.scrollHeight;
    savedScrollTopRef.current = lastScrollTopRef.current = el.scrollTop;
    prevClientHeightRef.current = el.clientHeight;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    wasAtBottomRef.current = distance <= 24;
    arrivalRef.current = start;
    setReadingArrival(Boolean(start));
    setIsReadingHistory(distance > 140);
    if (!wasAtBottomRef.current) captureReadingAnchor();
    const latest = blocks[blocks.length - 1];
    if (latest && (newText || newPrompt)) {
      if (cursorSaveTimerRef.current !== null) window.clearTimeout(cursorSaveTimerRef.current);
      if (!prompt && reply && !wasAtBottomRef.current) {
        onReadingBlockChange?.(reply.block_id, 0);
      } else {
        // Prompts are UI, not story blocks. The end of the last committed block
        // maps back to the pending prompt on reload.
        onReadingBlockChange?.(latest.block_id, latest.text.length);
      }
    }
    window.requestAnimationFrame(() => {
      programmaticScrollRef.current = false;
    });
  }, [tail, promptKey, lastBlockId, isVisible, routeKey, blocks, onReadingBlockChange, captureReadingAnchor]);

  // Keep the latest dialogue pinned when the reader viewport resizes (e.g. Android soft keyboard open/close,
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
    // Keep the measured anchor, not a reference to the live DOM: the player may
    // switch tabs or branches before the debounce expires.
    const anchor = wasAtBottomRef.current ? null : anchorRef.current;
    const block = anchor ? blocks.find((b) => b.block_id === anchor.blockId) : blocks[blocks.length - 1];
    if (!block) return;
    const offset = Math.round((anchor?.offsetRatio ?? 1) * block.text.length);
    cursorSaveTimerRef.current = window.setTimeout(() => {
      cursorSaveTimerRef.current = null;
      onReadingBlockChange(block.block_id, offset);
    }, 350);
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
    const arrival = arrivalRef.current;
    setReadingArrival(Boolean(arrival?.isConnected && el.scrollTop + 24 >= readingTop(el, arrival)));
    if (wasAtBottomRef.current) {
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
    setIsReadingHistory(false);
    setHasUnreadBelow(false);
    anchorRef.current = null;
    const el = viewportRef.current;
    if (!el) return;
    const target = activePrompt(el) ?? (hasUnreadBelow ? arrivalRef.current : null);
    arrivalRef.current = target;
    el.scrollTop = target?.isConnected ? readingTop(el, target) : el.scrollHeight;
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
      className={`reader-viewport mac-scroll ${readingOpening ? 'is-opening' : ''}`}
      onScroll={handleScroll}
      aria-label="正文阅读流"
    >
      <div className="reader-column">
        {blocks.map((block, index) => {
          let revealPhase: BlockRevealPhase = 'immediate';
          if (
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
              isFirstIntro={index === 0}
              isOpening={block.block_id === opening?.block_id}
              isFresh={effectiveFreshTurnId !== null && block.turn_id === effectiveFreshTurnId}
              typewriterReveal={typewriterReveal}
              revealPhase={revealPhase}
              onRevealComplete={handleBlockRevealComplete}
              busy={busy}
              turnAction={
                !isIntroMode && !showThinking
                  ? (turnActionByBlockId.get(block.block_id) ?? null)
                  : null
              }
              onCopyTurn={handleCopyTurn}
              onRewriteLatest={onRewriteLatest}
              onBacktrackTurn={onBacktrackTurn}
            />
          );
        })}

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
            startedAt={pendingUserInput?.startedAt}
            stage={generationStage}
          />
        )}

        {/* Zero-barrier onboarding card when using local engine without an API key or built-in model */}
        {needsModelConfig && !showThinking && !showTurnRecovery && !turnError && onOpenModelSettings && (
          <div className="reader-connection-note" role="note">
            <span>可以先读开篇。自由行动和场外提问需要连接 AI 主持。</span>
            <button type="button" className="btn btn-ghost" onClick={onOpenModelSettings}>
              设置线路
            </button>
          </div>
        )}

        {/* Inline recovery bar when a real LLM turn failed or was stopped */}
        {showTurnRecovery && turnError?.recovery_action !== 'configure_model' &&
          turnError?.recovery_action !== 'retry_same_operation' && (onRetryTurn || onRestoreInput) && (
          <div className="turn-recovery-bar" role="status">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>
                {snapshot.turn_phase === 'stopped' ? '本轮生成已中止' : '本轮未能完成落笔'}
              </span>
              {snapshot.turn_phase === 'failed' && (
                <span style={{ fontSize: 12, color: 'var(--ink-secondary)', fontWeight: 400 }}>
                  {turnError?.error_code === 'INVALID_PROPOSAL'
                    ? '主持输出未通过本轮规则校验，可直接点「重试本轮」或稍改说法重发。'
                    : turnError?.error_code === 'MODEL_NETWORK_ERROR'
                      ? '模型接口超时或网络波动，请点「重试本轮」或在设置中切换体验线路。'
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
          {isReadingHistory && !readingArrival && (promptKey || hasUnreadBelow || (!readingOpening && !readingIntro)) && (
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
              <span>{snapshot.needs_specialty_setup ? '前往选择本事' : promptKey ? '前往判定' :
                hasUnreadBelow ? '回到当前段落 · 有新文' : '回到当前段落'}</span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
