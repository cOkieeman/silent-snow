import { useEffect, useState } from 'react';
import type { GenerationStage } from '../contracts/public';
import { IconStop } from '../design/icons';

function getThinkingLabel(stage: GenerationStage | null | undefined, sec: number): string {
  if (stage === 'repairing') return '复核前文脉络中…';
  if (stage === 'extracting') return '整理本回行迹中…';
  if (stage === 'writing') {
    return sec >= 8 ? '落雪无声，静候下文…' : '研墨续笔中…';
  }
  if (sec >= 12) return '落雪无声，静候下文…';
  if (sec >= 5) return '斟酌字句中…';
  return '研墨续笔中…';
}

interface InkThinkingStripProps {
  startedAt?: number;
  stage?: GenerationStage | null;
  onStopGeneration?: () => void;
}

/**
 * Self-contained waiting indicator so its 1-second timer never triggers
 * re-renders across the full NovelReader story block list.
 */
export function InkThinkingStrip({ startedAt, stage, onStopGeneration }: InkThinkingStripProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const baseTime = startedAt ?? Date.now();
    setElapsedSec(Math.max(0, Math.floor((Date.now() - baseTime) / 1000)));
    const timer = window.setInterval(() => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - baseTime) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  return (
    <div className="ink-thinking-strip is-quiet-line" role="status" aria-live="polite">
      <div className="ink-thinking-row">
        <div className="ink-thinking-left">
          <span className="ink-thinking-label">{getThinkingLabel(stage, elapsedSec)}</span>
          {elapsedSec >= 3 && <span className="ink-thinking-time tabular">{elapsedSec}s</span>}
        </div>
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
      <div className="ink-thinking-hairline" aria-hidden="true" />
    </div>
  );
}
