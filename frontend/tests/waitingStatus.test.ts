import { describe, expect, it } from 'vitest';
import { deriveWaitingStatus, getConcreteStageLabel } from '../src/reader/waitingStatus';

describe('deriveWaitingStatus (30 / 60 / 120s thresholds & concrete stages)', () => {
  it('maps writing / extracting / repairing stages cleanly', () => {
    expect(getConcreteStageLabel('writing')).toBe('撰写正文中');
    expect(getConcreteStageLabel('extracting')).toBe('整理状态记录中');
    expect(getConcreteStageLabel('repairing')).toBe('复核修正中');
    expect(getConcreteStageLabel(null)).toBe('等待模型响应');
  });

  it('keeps initial <30s strip minimal without sync button', () => {
    const view = deriveWaitingStatus('writing', 10);
    expect(view.threshold).toBe(0);
    expect(view.showSyncAction).toBe(false);
    expect(view.detailNote).toBeNull();
  });

  it('shows concrete stage and sync button at 30s, 60s, and 120s with concise guidance', () => {
    const s30 = deriveWaitingStatus('extracting', 30);
    expect(s30.threshold).toBe(30);
    expect(s30.headline).toContain('整理状态记录中');
    expect(s30.showSyncAction).toBe(true);
    expect(s30.detailNote).toContain('同步存档');

    const s60 = deriveWaitingStatus('repairing', 65);
    expect(s60.threshold).toBe(60);
    expect(s60.headline).toContain('复核修正中');
    expect(s60.showSyncAction).toBe(true);
    expect(s60.detailNote).toContain('中止');

    const s120 = deriveWaitingStatus('writing', 120);
    expect(s120.threshold).toBe(120);
    expect(s120.headline).toContain('撰写正文中');
    expect(s120.showSyncAction).toBe(true);
    expect(s120.detailNote).toContain('180s');
    expect(s120.detailNote).toContain('240s');
  });
});
