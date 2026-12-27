import { useEffect, useRef, useState } from 'react';
import type { GenerationStage } from '../contracts/public';
import { IconRefresh, IconStop } from '../design/icons';
import { deriveWaitingStatus, type WaitThresholdSec } from './waitingStatus';

interface InkThinkingStripProps {
  startedAt?: number;
  stage?: GenerationStage | null;
  syncing?: boolean;
  onSyncArchive?: () => void;
  onStopGeneration?: () => void;
  onWaitThreshold?: (thresholdSec: Exclude<WaitThresholdSec, 0>) => void;
}

/**
 * Self-contained waiting indicator so its 1-second timer never triggers
 * re-renders across the full NovelReader story block list.
 */
export function InkThinkingStrip({
  startedAt,
  stage,
  syncing = false,
  onSyncArchive,
  onStopGeneration,
  onWaitThreshold
}: InkThinkingStripProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const reportedThresholdRef = useRef<WaitThresholdSec>(0);
  const onWaitThresholdRef = useRef(onWaitThreshold);
  onWaitThresholdRef.current = onWaitThreshold;

  useEffect(() => {
    const baseTime = startedAt ?? Date.now();
    reportedThresholdRef.current = 0;
    const compute = () => Math.max(0, Math.floor((Date.now() - baseTime) / 1000));
    setElapsedSec(compute());
    const timer = window.setInterval(() => {
      setElapsedSec(compute());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const status = deriveWaitingStatus(stage, elapsedSec);

  useEffect(() => {
    if (status.threshold > reportedThresholdRef.current && status.threshold !== 0) {
      reportedThresholdRef.current = status.threshold;
      onWaitThresholdRef.current?.(status.threshold);
    }
  }, [status.threshold]);

  return (
    <div className="ink-thinking-strip is-quiet-line" role="status" aria-live="polite">
      <div className="ink-thinking-row">
        <div className="ink-thinking-left">
          <span className="ink-thinking-label">{status.headline}</span>
          {elapsedSec >= 3 && <span className="ink-thinking-time tabular">{elapsedSec}s</span>}
        </div>
        <div className="ink-thinking-actions">
          {status.showSyncAction && onSyncArchive && (
            <button
              type="button"
              className="ink-thinking-sync-btn"
              disabled={syncing}
              onClick={onSyncArchive}
            >
              <IconRefresh size={11} />
              <span>{syncing ? '同步中…' : '同步存档'}</span>
            </button>
          )}
          {onStopGeneration && (
            <button
              type="button"
              className="ink-thinking-stop-btn"
              onClick={onStopGeneration}
            >
              <IconStop size={11} />
              <span>中止</span>
            </button>
          )}
        </div>
      </div>
      {status.detailNote && <div className="ink-thinking-note">{status.detailNote}</div>}
      <div className="ink-thinking-hairline" aria-hidden="true" />
    </div>
  );
}
