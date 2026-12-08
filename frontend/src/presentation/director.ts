import { useCallback, useEffect, useRef, useState } from 'react';
import { getCachedAsset, type PublicAssetManifest } from '../contracts/assetManifest';
import type { PresentationCue, StoryBlock } from '../contracts/public';
import type { ReadingProgressSignal } from '../reader/NovelReader';
import { audioEngine } from './audioEngine';

/**
 * PresentationDirector — unified lifecycle coordinator for approved PresentationCues.
 *
 * Reuses the existing public `PresentationCue` contract (zero new hidden fields):
 * - Enforces route scope (`campaign_id:branch_id`); switching branches immediately cancels stale cues.
 * - Holds incoming CG cues in `waiting` until the anchored block is revealed (typewriter complete)
 *   AND visible inside the reader viewport while the app is foregrounded.
 * - Quietly preloads waiting CG assets so the reveal is instant once reading reaches the anchor.
 * - Distinguishes `completed` (actually shown & exposure-receipt eligible) vs `skipped`
 *   (dismissed before display; persisted per device/route so it won't loop-requeue, without
 *   submitting a fake exposure receipt).
 */

export type CueLifecycleState = 'waiting' | 'running' | 'completed' | 'cancelled' | 'skipped';

interface TrackedCue {
  cue: PresentationCue;
  routeKey: string;
  state: CueLifecycleState;
}

const SKIPPED_CG_STORAGE_KEY = 'xueluo_skipped_cg_cues_v1';

function loadSkippedCueKeys(): Set<string> {
  try {
    const raw = localStorage.getItem(SKIPPED_CG_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function saveSkippedCueKey(key: string): void {
  try {
    const set = loadSkippedCueKeys();
    set.add(key);
    const list = [...set].slice(-200);
    localStorage.setItem(SKIPPED_CG_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

function preloadImageQuietly(url: string | undefined): void {
  if (!url || typeof Image === 'undefined') return;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
}

export interface PresentationDirectorOptions {
  routeKey: string;
  manifest: PublicAssetManifest | null;
  blocks: StoryBlock[];
  onRecordCgExposure: (cue: PresentationCue) => Promise<void> | void;
}

export function usePresentationDirector({
  routeKey,
  manifest,
  blocks,
  onRecordCgExposure
}: PresentationDirectorOptions) {
  const [activeCgCue, setActiveCgCue] = useState<PresentationCue | null>(null);
  const trackedRef = useRef<Map<string, TrackedCue>>(new Map());
  const skippedKeysRef = useRef<Set<string>>(loadSkippedCueKeys());
  const readingSignalRef = useRef<ReadingProgressSignal | null>(null);
  const activeRouteRef = useRef<string>(routeKey);
  const blocksRef = useRef<StoryBlock[]>(blocks);
  blocksRef.current = blocks;
  const manifestRef = useRef<PublicAssetManifest | null>(manifest);
  manifestRef.current = manifest;

  const isAnchorSatisfied = useCallback(
    (cue: PresentationCue, signal: ReadingProgressSignal | null): boolean => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return false;
      }
      if (!signal || signal.routeKey !== activeRouteRef.current) return false;
      if (!signal.isVisible || signal.isReadingHistory) return false;

      const revealed = new Set(signal.revealedBlockIds);
      const visible = new Set(signal.visibleBlockIds);
      const currentBlocks = blocksRef.current;

      // 1. Explicit anchor_block_id -> ALWAYS wait until mounted, revealed & visible (never fall through before mount!)
      if (cue.anchor_block_id) {
        const exists = currentBlocks.some((b) => b.block_id === cue.anchor_block_id);
        if (!exists) return false;
        return revealed.has(cue.anchor_block_id) && visible.has(cue.anchor_block_id);
      }

      // 2. Turn-scoped cue -> wait until blocks of that turn are mounted & prose revealed (and latest visible)
      if (cue.turn_id) {
        const turnBlocks = currentBlocks.filter((b) => b.turn_id === cue.turn_id);
        if (turnBlocks.length === 0) return false;
        const turnProse = turnBlocks.filter(
          (b) => b.kind === 'narration' || b.kind === 'dialogue' || b.kind === 'ending'
        );
        if (turnProse.length > 0) {
          const allRevealed = turnProse.every((b) => revealed.has(b.block_id));
          if (!allRevealed) return false;
          const tail = turnProse[turnProse.length - 1];
          // Satisfied if the final block of the turn is visible OR the turn is settled at bottom
          return visible.has(tail.block_id) || signal.settledTurnId === cue.turn_id;
        }
      }

      // 3. Fallback for cues without explicit anchor_block_id or turn_id
      return true;
    },
    []
  );

  const tryPromoteWaitingCg = useCallback(() => {
    const currentRoute = activeRouteRef.current;
    if (!currentRoute) return;

    // Never stack two CG curtains at once
    for (const item of trackedRef.current.values()) {
      if (item.routeKey === currentRoute && item.state === 'running') {
        return;
      }
    }

    const signal = readingSignalRef.current;
    for (const item of trackedRef.current.values()) {
      if (item.routeKey !== currentRoute || item.state !== 'waiting') continue;
      if (isAnchorSatisfied(item.cue, signal)) {
        item.state = 'running';
        setActiveCgCue(item.cue);
        return;
      }
    }
  }, [isAnchorSatisfied]);

  // Cancel all stale cues when routeKey changes (campaign or branch switch)
  useEffect(() => {
    const prevRoute = activeRouteRef.current;
    activeRouteRef.current = routeKey;
    if (prevRoute && prevRoute !== routeKey) {
      for (const item of trackedRef.current.values()) {
        if (item.routeKey === prevRoute && (item.state === 'waiting' || item.state === 'running')) {
          item.state = 'cancelled';
        }
      }
      setActiveCgCue(null);
      audioEngine.resetForRouteChange();
    }
  }, [routeKey]);

  // Re-evaluate waiting cues whenever blocks mount/update or app returns to foreground
  useEffect(() => {
    tryPromoteWaitingCg();
  }, [blocks, tryPromoteWaitingCg]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        tryPromoteWaitingCg();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [tryPromoteWaitingCg]);

  const seedHistoricalCues = useCallback((forRouteKey: string, historicalCues: PresentationCue[]) => {
    for (const cue of historicalCues) {
      if (cue.channel === 'cg' && cue.action === 'show') {
        trackedRef.current.set(cue.cue_id, {
          cue,
          routeKey: forRouteKey,
          state: 'completed'
        });
      }
    }
    setActiveCgCue(null);
  }, []);

  const enqueueApprovedCues = useCallback(
    (forRouteKey: string, incomingCues: PresentationCue[]) => {
      if (!forRouteKey || forRouteKey !== activeRouteRef.current) return;
      let added = false;
      for (const cue of incomingCues) {
        if (cue.channel !== 'cg' || cue.action !== 'show') continue;
        if (trackedRef.current.has(cue.cue_id)) continue;
        const skipKey = `${forRouteKey}::${cue.cue_id}`;
        if (skippedKeysRef.current.has(skipKey)) {
          trackedRef.current.set(cue.cue_id, {
            cue,
            routeKey: forRouteKey,
            state: 'skipped'
          });
          continue;
        }
        trackedRef.current.set(cue.cue_id, {
          cue,
          routeKey: forRouteKey,
          state: 'waiting'
        });
        added = true;
        // Preload asset quietly while waiting for the player to read up to the anchor
        const asset = getCachedAsset(manifestRef.current, cue.asset_id);
        preloadImageQuietly(asset?.url);
      }
      if (added) {
        tryPromoteWaitingCg();
      }
    },
    [tryPromoteWaitingCg]
  );

  const handleReadingSignal = useCallback(
    (signal: ReadingProgressSignal) => {
      readingSignalRef.current = signal;
      tryPromoteWaitingCg();
    },
    [tryPromoteWaitingCg]
  );

  const markCgDisplayed = useCallback(
    async (cue: PresentationCue) => {
      const entry = trackedRef.current.get(cue.cue_id);
      if (entry) {
        if (entry.state === 'completed' || entry.state === 'cancelled') return;
        entry.state = 'completed';
      }
      await onRecordCgExposure(cue);
    },
    [onRecordCgExposure]
  );

  const dismissActiveCg = useCallback(() => {
    setActiveCgCue((current) => {
      if (current) {
        const entry = trackedRef.current.get(current.cue_id);
        if (entry && entry.state === 'running') {
          // Dismissed before confirmed visible display -> mark skipped (do NOT fake exposure!)
          entry.state = 'skipped';
          const skipKey = `${entry.routeKey}::${current.cue_id}`;
          skippedKeysRef.current.add(skipKey);
          saveSkippedCueKey(skipKey);
        }
      }
      return null;
    });
    window.setTimeout(() => tryPromoteWaitingCg(), 60);
  }, [tryPromoteWaitingCg]);

  const resetAll = useCallback(() => {
    for (const item of trackedRef.current.values()) {
      if (item.state === 'waiting' || item.state === 'running') {
        item.state = 'cancelled';
      }
    }
    trackedRef.current.clear();
    readingSignalRef.current = null;
    setActiveCgCue(null);
  }, []);

  return {
    activeCgCue,
    setActiveCgCue,
    seedHistoricalCues,
    enqueueApprovedCues,
    handleReadingSignal,
    markCgDisplayed,
    dismissActiveCg,
    resetAll
  };
}
