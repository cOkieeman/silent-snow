import { useEffect, useState } from 'react';
import type { PendingFate } from '../contracts/public';
import { IconDice } from '../design/icons';
import { triggerHaptic } from '../platform/bridge';
import { audioEngine } from '../presentation/audioEngine';
import './reader.css';

interface FateSlipProps {
  fate: PendingFate;
  disabled: boolean;
  onConfirmGmRoll?: () => void;
  onChooseSelfRoll?: () => void;
  onSubmitPlayerRoll?: (rawRoll: number) => void;
}

/**
 * Fate Dice Slip ("这一下，看运气。").
 * Strictly hides DC, bonus, and stakes (fate rolls are un-modified d20 and cannot be cancelled).
 */
const FATE_PREVIEW_STEPS = [7, 15, 4, 18, 11, 2, 16, 9, 13, 6];

export function FateSlip({
  fate,
  disabled,
  onConfirmGmRoll,
  onChooseSelfRoll,
  onSubmitPlayerRoll
}: FateSlipProps) {
  const [selfRollText, setSelfRollText] = useState('11');
  const [rollError, setRollError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [rollingPreview, setRollingPreview] = useState<number | null>(null);
  const awaitingSelfRoll = fate.status === 'awaiting_player_roll';
  const locked = fate.status === 'locked';

  useEffect(() => {
    if (!locked && !submitting) {
      setRollingPreview(null);
      return;
    }
    const reduced = document.documentElement.getAttribute('data-reduced-motion') === 'true';
    if (reduced) {
      setRollingPreview(null);
      return;
    }
    let ticks = 0;
    const interval = window.setInterval(() => {
      ticks += 1;
      setRollingPreview(FATE_PREVIEW_STEPS[ticks % FATE_PREVIEW_STEPS.length]);
      if (locked && ticks >= 10) {
        window.clearInterval(interval);
        setRollingPreview(null);
        setSubmitting(false);
      }
    }, 70);
    return () => window.clearInterval(interval);
  }, [locked, submitting]);

  const handleGmRoll = () => {
    setRollError(null);
    setSubmitting(true);
    audioEngine.playUiSfx('dice');
    triggerHaptic('medium');
    onConfirmGmRoll?.();
  };

  const handleSelfRoll = () => {
    const num = Number(selfRollText);
    if (!Number.isInteger(num) || num < 1 || num > 20 || !onSubmitPlayerRoll) {
      setRollError('请输入 1 至 20 的整数点数');
      return;
    }
    setRollError(null);
    setSubmitting(true);
    audioEngine.playUiSfx('dice');
    triggerHaptic('medium');
    onSubmitPlayerRoll(num);
  };

  const isRolling = rollingPreview !== null || (submitting && !locked);

  return (
    <div className={`check-slip ${locked ? 'is-resolved' : ''}`}>
      <div className="check-slip-header">
        <div className="check-slip-title">
          <IconDice size={16} />
          <span>{fate.prompt}</span>
        </div>
        <span className="check-dc-label tabular">命运骰 · d20</span>
      </div>

      <div className={`check-result-banner ${isRolling ? 'is-rolling' : ''}`}>
        <div className="check-result-left">
          <span
            className={`check-die-medallion tabular ${isRolling ? 'is-rolling' : locked ? 'is-pass' : ''}`}
            aria-hidden="true"
          >
            {isRolling ? (rollingPreview ?? '？') : locked ? '命' : '？'}
          </span>
          <div className="check-result-detail">
            <span className="check-result-math tabular">
              {isRolling ? '命运筹签落定中…' : locked ? '命运骰已落定' : '等待掷骰'}
            </span>
            <span className="check-result-sub">
              {locked ? '正在续写后文…' : '命运骰不计专长加值，由天意落定。'}
            </span>
          </div>
        </div>
        <span
          className={`check-result-verdict ${locked && !isRolling ? 'is-stamped is-crit' : 'is-pending'}`}
          aria-hidden={!locked || isRolling}
        >
          {locked && !isRolling ? '已掷' : '待定'}
        </span>
      </div>

      {!locked && (
        <div className="check-actions">
          {!awaitingSelfRoll && onConfirmGmRoll && (
            <button
              type="button"
              className="btn btn-cinnabar check-roll-primary"
              disabled={disabled || submitting}
              onClick={handleGmRoll}
            >
              主持代掷
            </button>
          )}

          {!awaitingSelfRoll && onChooseSelfRoll && (
            <button
              type="button"
              className="btn btn-ghost check-roll-quiet"
              disabled={disabled || submitting}
              onClick={onChooseSelfRoll}
            >
              自行掷骰
            </button>
          )}

          {onSubmitPlayerRoll && (
            <div className="self-roll-group">
              <label htmlFor={`fate-${fate.decision_id}`} className="check-disclosure">
                {awaitingSelfRoll ? '报点' : 'd20'}
              </label>
              <input
                id={`fate-${fate.decision_id}`}
                type="number"
                min={1}
                max={20}
                value={selfRollText}
                onChange={(e) => {
                  setSelfRollText(e.target.value);
                  if (rollError) setRollError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSelfRoll();
                  }
                }}
                className="self-roll-input tabular"
                aria-label="命运骰点数（1到20）"
              />
              <button
                type="button"
                className={awaitingSelfRoll ? 'btn btn-cinnabar check-roll-primary' : 'btn btn-ghost check-roll-quiet'}
                style={{ minHeight: '30px', padding: '0 11px' }}
                disabled={disabled || submitting}
                onClick={handleSelfRoll}
              >
                确认
              </button>
            </div>
          )}
        </div>
      )}

      {rollError && <div className="check-roll-error" role="alert">{rollError}</div>}
    </div>
  );
}
