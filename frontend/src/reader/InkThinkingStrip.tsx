import { useEffect, useState } from 'react';
import type { GenerationStage } from '../contracts/public';

interface InkThinkingStripProps {
  startedAt?: number;
  stage?: GenerationStage | null;
}

export function InkThinkingStrip({ startedAt, stage }: InkThinkingStripProps) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    setWaiting(false);
    const delay = Math.max(0, (startedAt ?? Date.now()) + 20000 - Date.now());
    const id = window.setTimeout(() => setWaiting(true), delay);
    return () => window.clearTimeout(id);
  }, [startedAt]);

  const label = waiting
    ? '这次等得有些久。可以继续等，或在下方停止。'
    : stage === 'repairing' ? '正在核对本回内容…'
    : stage === 'extracting' ? '正在整理本回记录…'
    : '等待下文…';
  return (
    <div className="ink-thinking-strip is-quiet-line" role="status">
      <span className="ink-thinking-label">{label}</span>
      <div className="ink-thinking-hairline" aria-hidden="true" />
    </div>
  );
}
