import { useEffect, useRef, useState } from 'react';
import type { PendingDecision } from '../contracts/public';
import { IconDice } from '../design/icons';
import { triggerHaptic } from '../platform/bridge';
import { audioEngine } from '../presentation/audioEngine';
import './reader.css';

interface CheckSlipProps {
  decision: PendingDecision;
  interactive: boolean;
  disabled: boolean;
  animateOnMount?: boolean;
  onConfirmGmRoll?: () => void;
  onChooseSelfRoll?: () => void;
  onSubmitPlayerRoll?: (rawRoll: number) => void;
  onCancel?: () => void;
}

/**
 * Inline Dice Proposal & Locked Result Slip.
 * - Shows DC, bonus, and stakes BEFORE roll (zero dice number shown prior to confirmation).
 * - Honestly discloses `tutorial_scripted` source without claiming fair RNG (R05).
 * - Never permits re-rolling once resolved (R08).
 */
const PREVIEW_ROLL_STEPS = [7, 15, 4, 18, 11, 2, 16, 9, 13, 6];

export function CheckSlip({
  decision,
  interactive,
  disabled,
  animateOnMount = false,
  onConfirmGmRoll,
  onChooseSelfRoll,
  onSubmitPlayerRoll,
  onCancel
}: CheckSlipProps) {
  const [selfRollText, setSelfRollText] = useState('12');
  const [rollError, setRollError] = useState<string | null>(null);
  const isResolved = decision.status === 'resolved' || decision.raw_roll !== null;
  const shouldAnimateFresh = animateOnMount && isResolved && decision.raw_roll !== null;
  const [submittingRoll, setSubmittingRoll] = useState(false);
  const [displayRoll, setDisplayRoll] = useState<number | null>(
    shouldAnimateFresh ? PREVIEW_ROLL_STEPS[0] : decision.raw_roll
  );
  const [rollingAnim, setRollingAnim] = useState(shouldAnimateFresh);
  const [verdictStamped, setVerdictStamped] = useState(isResolved && !shouldAnimateFresh);
  const prevRawRef = useRef<number | null>(shouldAnimateFresh ? null : decision.raw_roll);

  // Immediately shake & cycle ivory die while waiting for engine commit after user clicks Roll
  useEffect(() => {
    if (!submittingRoll || isResolved) return;
    const reduced = document.documentElement.getAttribute('data-reduced-motion') === 'true';
    if (reduced) return;
    let idx = 0;
    setDisplayRoll(PREVIEW_ROLL_STEPS[0]);
    const interval = window.setInterval(() => {
      idx = (idx + 1) % PREVIEW_ROLL_STEPS.length;
      setDisplayRoll(PREVIEW_ROLL_STEPS[idx]);
    }, 76);
    return () => window.clearInterval(interval);
  }, [submittingRoll, isResolved]);

  // Reset submitting flag if button becomes enabled again without resolving (e.g. cancelled/failed)
  useEffect(() => {
    if (!disabled && !isResolved && submittingRoll) {
      setSubmittingRoll(false);
      setDisplayRoll(null);
    }
  }, [disabled, isResolved, submittingRoll]);

  // Trigger brief tactile d20 tumble + seal stamp ONLY when a roll transitions live (or mounts fresh on current turn).
  // Uses deterministic visual stepping (zero client RNG) landing strictly on engine-locked `decision.raw_roll`.
  useEffect(() => {
    const nextRaw = decision.raw_roll;
    if (nextRaw === null) {
      prevRawRef.current = null;
      if (!submittingRoll) {
        setDisplayRoll(null);
      }
      setRollingAnim(false);
      setVerdictStamped(false);
      return;
    }
    setSubmittingRoll(false);
    const reduced = document.documentElement.getAttribute('data-reduced-motion') === 'true';
    if (prevRawRef.current === null && !reduced) {
      prevRawRef.current = nextRaw;
      setRollingAnim(true);
      setVerdictStamped(false);
      audioEngine.playUiSfx('dice');
      triggerHaptic('medium');
      let ticks = 0;
      const interval = window.setInterval(() => {
        ticks += 1;
        if (ticks <= PREVIEW_ROLL_STEPS.length) {
          const offset = (nextRaw + PREVIEW_ROLL_STEPS[ticks - 1]) % 20;
          setDisplayRoll(offset === 0 ? 20 : offset);
        } else {
          window.clearInterval(interval);
          setDisplayRoll(nextRaw);
          setRollingAnim(false);
          setVerdictStamped(true);
          audioEngine.playUiSfx(decision.succeeded ? 'pass' : 'fail');
          triggerHaptic(decision.succeeded ? 'success' : 'warning');
        }
      }, 74);
      return () => window.clearInterval(interval);
    }
    if (prevRawRef.current === null && reduced) {
      audioEngine.playUiSfx(decision.succeeded ? 'pass' : 'fail');
    }
    prevRawRef.current = nextRaw;
    setDisplayRoll(nextRaw);
    setRollingAnim(false);
    setVerdictStamped(true);
  }, [decision.raw_roll, decision.succeeded]);

  const isTutorial =
    decision.rule_ref === '00§5.1-eavesdrop-tutorial' || decision.rule_ref === '00§5.1';
  const awaitingSelfRoll = decision.status === 'awaiting_player_roll';
  const isActivelyRolling = rollingAnim || (submittingRoll && !isResolved);

  const handleGmRoll = () => {
    setSubmittingRoll(true);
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
    setSubmittingRoll(true);
    audioEngine.playUiSfx('dice');
    triggerHaptic('medium');
    onSubmitPlayerRoll(num);
  };

  const isCrit =
    Boolean(decision.succeeded) &&
    decision.raw_roll !== null &&
    decision.total !== null &&
    (decision.raw_roll === 20 || decision.total >= decision.difficulty_dc + 4);

  return (
    <div className={`check-slip ${isResolved ? 'is-resolved' : ''}`}>
      <div className="check-slip-header">
        <div className="check-slip-title">
          <IconDice size={16} />
          <span>{decision.action_summary}</span>
        </div>
        <span className="check-dc-label tabular">
          难度 {decision.difficulty_dc}
          {decision.bonus > 0 && decision.specialty_label
            ? ` · ${decision.specialty_label} +${decision.bonus}`
            : ' · 加值 +0'}
        </span>
      </div>

      {!isResolved && (
        <div className="check-stakes-line">
          <span>
            <strong>成</strong>：{decision.success_stakes}
          </span>
          <span>
            <strong>败</strong>：{decision.failure_stakes}
          </span>
        </div>
      )}

      {/* Always-present fixed-height Ivory Die Tray (zero layout jump before/during/after roll) */}
      <div className={`check-result-banner ${isActivelyRolling ? 'is-rolling' : ''}`}>
        <div className="check-result-left">
          <span
            className={`check-die-medallion tabular ${isActivelyRolling ? 'is-rolling' : ''} ${
              !isActivelyRolling && isResolved && verdictStamped
                ? decision.succeeded
                  ? 'is-pass'
                  : 'is-fail'
                : ''
            }`}
            aria-hidden="true"
          >
            {isActivelyRolling || isResolved ? (displayRoll ?? decision.raw_roll ?? '？') : '？'}
          </span>
          <div className="check-result-detail">
            <span className="check-result-math tabular">
              {isActivelyRolling ? (
                <>筹签落定中…</>
              ) : isResolved && decision.raw_roll !== null && decision.total !== null ? (
                <>
                  掷得 {displayRoll ?? decision.raw_roll}
                  {decision.bonus > 0 ? ` + ${decision.bonus}` : ''} = {decision.total}
                </>
              ) : (
                <>等待掷骰</>
              )}
            </span>
            <span className="check-result-sub tabular">
              {isResolved
                ? `难度 ${decision.difficulty_dc}${decision.specialty_label && decision.bonus > 0 ? ` · ${decision.specialty_label} +${decision.bonus}` : ''}`
                : isTutorial
                  ? '掷 1 颗 20 面骰，点数 + 加值 ≥ 难度即成（开场示范）'
                  : '掷 1 颗 20 面骰，点数 + 加值 ≥ 难度即成'}
            </span>
          </div>
        </div>

        <span
          className={`check-result-verdict ${
            isResolved && verdictStamped
              ? `is-stamped ${decision.succeeded ? (isCrit ? 'is-crit' : 'is-pass') : 'is-fail'}`
              : 'is-pending'
          }`}
          aria-hidden={!isResolved || !verdictStamped}
          title={isResolved ? (decision.succeeded ? '检定通过' : '检定未过') : undefined}
        >
          {isResolved && verdictStamped ? (decision.succeeded ? (isCrit ? '大成' : '成') : '失') : '待定'}
        </span>
      </div>

      {isResolved && decision.source_disclosure && (
        <div className="check-disclosure">{decision.source_disclosure}</div>
      )}

      {interactive && !isResolved && (
        <div className="check-actions">
          {!awaitingSelfRoll && decision.allow_gm_roll && onConfirmGmRoll && (
            <button
              type="button"
              className="btn btn-cinnabar check-roll-primary"
              disabled={disabled || submittingRoll}
              onClick={handleGmRoll}
            >
              {isTutorial ? '主持代掷（教学）' : '主持代掷'}
            </button>
          )}

          {!awaitingSelfRoll && decision.allow_player_self_roll && onChooseSelfRoll && (
            <button
              type="button"
              className="btn btn-ghost check-roll-quiet"
              disabled={disabled || submittingRoll}
              onClick={onChooseSelfRoll}
            >
              自行掷骰
            </button>
          )}

          {decision.allow_player_self_roll && onSubmitPlayerRoll && (
            <div className="self-roll-group">
              <label htmlFor={`roll-${decision.decision_id}`} className="check-disclosure">
                {awaitingSelfRoll ? '报点' : 'd20'}
              </label>
              <input
                id={`roll-${decision.decision_id}`}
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
                aria-label="自行掷骰点数（1到20）"
              />
              <button
                type="button"
                className={awaitingSelfRoll ? 'btn btn-cinnabar check-roll-primary' : 'btn btn-ghost check-roll-quiet'}
                style={{ minHeight: '30px', padding: '0 11px' }}
                disabled={disabled || submittingRoll}
                onClick={handleSelfRoll}
              >
                确认
              </button>
            </div>
          )}

          {onCancel && (
            <button
              type="button"
              className="btn btn-subtle"
              disabled={disabled || submittingRoll}
              onClick={onCancel}
            >
              换个办法
            </button>
          )}
        </div>
      )}

      {rollError && <div className="check-roll-error" role="alert">{rollError}</div>}
    </div>
  );
}
