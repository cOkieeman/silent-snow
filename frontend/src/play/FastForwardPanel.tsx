import { useState } from 'react';
import type { SceneMeta } from '../contracts/public';
import { isSafeComposerEnterSubmit } from './composerRules';
import { FAST_FORWARD_OPTIONS, HOURS, QUARTERS, sceneTimeLabel, waitUntilDawn, waitUntilTime } from './storyTime';

interface FastForwardPanelProps {
  scene: SceneMeta;
  busy: boolean;
  onWait: (minutes: number, until?: string) => void;
}

export function FastForwardPanel({ scene, busy, onWait }: FastForwardPanelProps) {
  const now = scene.minute_of_day;
  const [hour, setHour] = useState(() => (Math.floor((now ?? 0) / 60) + 1) % 24);
  const [quarter, setQuarter] = useState(0);
  const [event, setEvent] = useState('');
  const [composing, setComposing] = useState(false);
  const dawn = waitUntilDawn(now);
  const target = waitUntilTime(now, hour * 60 + quarter * 15);
  const submitEvent = () => {
    const text = event.trim();
    if (text && !busy && !composing) onWait(720, text);
  };

  return (
    <div className="ff-panel" role="group" aria-label="选择推进时长或目标时点">
      <div className="ff-current">
        <span>此刻 · {sceneTimeLabel(scene)}</span>
        <span>途中有事会提前停下</span>
      </div>
      <div className="ff-preset-row">
        {FAST_FORWARD_OPTIONS.map(opt => (
          <button key={opt.minutes} type="button" disabled={busy} onClick={() => onWait(opt.minutes)}>
            {opt.label}
          </button>
        ))}
      </div>
      {dawn && target && (
        <>
          <button
            type="button"
            className="ff-dawn"
            disabled={busy}
            onClick={() => onWait(dawn.minutes, dawn.until)}
          >
            至次日清晨 · 卯正
          </button>
          <div className="ff-section">
            <span>至指定时辰</span>
            <div className="ff-row">
              <select aria-label="指定时辰" value={hour} disabled={busy}
                onChange={e => setHour(Number(e.target.value))}>
                {HOURS.map((name, i) => <option key={name} value={i}>{name}</option>)}
              </select>
              <select aria-label="刻数" value={quarter} disabled={busy}
                onChange={e => setQuarter(Number(e.target.value))}>
                {QUARTERS.map((name, i) => <option key={i} value={i}>{name || '整'}</option>)}
              </select>
              <button type="button" className="ff-go" disabled={busy}
                onClick={() => onWait(target.minutes, target.until)}>
                等到{target.until}
              </button>
            </div>
          </div>
        </>
      )}
      <div className="ff-section">
        <span>等一件事 · 最多六个时辰</span>
        <div className="ff-row">
          <input
            type="text"
            value={event}
            disabled={busy}
            maxLength={80}
            onChange={e => setEvent(e.target.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={e => {
              if (isSafeComposerEnterSubmit(e, composing)) {
                e.preventDefault();
                submitEvent();
              }
            }}
            placeholder="如城门打开、听见她说话"
            aria-label="自定义快进目标时点"
          />
          <button type="button" className="ff-go" disabled={busy || composing || !event.trim()} onClick={submitEvent}>
            等候
          </button>
        </div>
      </div>
    </div>
  );
}
