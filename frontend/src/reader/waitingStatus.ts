import type { GenerationStage } from '../contracts/public';

export type WaitThresholdSec = 0 | 30 | 60 | 120;

export interface WaitingStatusView {
  threshold: WaitThresholdSec;
  stageLabel: string;
  headline: string;
  detailNote: string | null;
  showSyncAction: boolean;
}

export function getConcreteStageLabel(stage: GenerationStage | null | undefined): string {
  if (stage === 'writing') return '撰写正文中';
  if (stage === 'extracting') return '整理状态记录中';
  if (stage === 'repairing') return '复核修正中';
  return '等待模型响应';
}

function getQuietInitialLabel(stage: GenerationStage | null | undefined, sec: number): string {
  if (stage === 'repairing') return '复核前文脉络中…';
  if (stage === 'extracting') return '整理本回行迹中…';
  if (stage === 'writing') {
    return sec >= 8 ? '落雪无声，静候下文…' : '研墨续笔中…';
  }
  if (sec >= 12) return '落雪无声，静候下文…';
  if (sec >= 5) return '斟酌字句中…';
  return '研墨续笔中…';
}

/**
 * Derives concise stage-aware waiting copy and action visibility for 30 / 60 / 120s thresholds.
 * Engine caps retries after 180s and aborts the turn at 240s; failed/stopped turns remain retryable.
 */
export function deriveWaitingStatus(
  stage: GenerationStage | null | undefined,
  elapsedSec: number
): WaitingStatusView {
  const sec = Math.max(0, Math.floor(elapsedSec));
  const stageLabel = getConcreteStageLabel(stage);

  if (sec >= 120) {
    return {
      threshold: 120,
      stageLabel,
      headline: `${stageLabel}…`,
      detailNote: '等待偏久，可继续等待、同步存档或中止后重试（180s 后不再追加重试，240s 自动中断）。',
      showSyncAction: true
    };
  }

  if (sec >= 60) {
    return {
      threshold: 60,
      stageLabel,
      headline: `${stageLabel}…`,
      detailNote: '仍在等待返回，可继续等待、点「同步存档」检查进度，或中止后重试。',
      showSyncAction: true
    };
  }

  if (sec >= 30) {
    return {
      threshold: 30,
      stageLabel,
      headline: `${stageLabel}…`,
      detailNote: '耗时较长，可继续等待，或点「同步存档」确认最新进度。',
      showSyncAction: true
    };
  }

  return {
    threshold: 0,
    stageLabel,
    headline: getQuietInitialLabel(stage, sec),
    detailNote: null,
    showSyncAction: false
  };
}
