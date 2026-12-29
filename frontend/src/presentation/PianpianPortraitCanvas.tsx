import { useEffect, useLayoutEffect, useRef } from 'react';

const PORTRAIT_INIT_WIDTH = 967;
const PORTRAIT_INIT_HEIGHT = 2160;

interface PortraitController {
  setExpression(expression: number): void;
  dispose(): void;
}

interface PianpianPortraitCanvasProps {
  expression: number;
  ready: boolean;
  ariaLabel: string;
  onReady: () => void;
  onFailure: () => void;
}

/**
 * Mounts and drives the animated winter Pianpian portrait canvas.
 * Reuses a single canvas and controller across expression changes; parent keys by routeKey
 * to reset on route switch and unmounts immediately upon leaving face_to_face / reducedMotion / failure.
 */
export function PianpianPortraitCanvas({
  expression,
  ready,
  ariaLabel,
  onReady,
  onFailure
}: PianpianPortraitCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<PortraitController | null>(null);
  const expressionRef = useRef(expression);
  const lastAppliedExpressionRef = useRef<number | null>(null);
  const onReadyRef = useRef(onReady);
  const onFailureRef = useRef(onFailure);
  const failActiveRef = useRef<() => void>(() => {});

  // Keep refs synchronously aligned on commit before any async import / microtask resolves.
  useLayoutEffect(() => {
    expressionRef.current = expression;
    onReadyRef.current = onReady;
    onFailureRef.current = onFailure;
  });

  // Mount-scoped controller lifecycle: created once per mount, disposed immediately on unmount/failure.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Ensure clean 967x2160 initial dimensions (also guards React StrictMode remount on same DOM node).
    if (canvas.width !== PORTRAIT_INIT_WIDTH || canvas.height !== PORTRAIT_INIT_HEIGHT) {
      canvas.width = PORTRAIT_INIT_WIDTH;
      canvas.height = PORTRAIT_INIT_HEIGHT;
    }

    let disposed = false;
    let readyFired = false;
    let localController: PortraitController | null = null;

    const handleReady = () => {
      if (disposed || readyFired) return;
      readyFired = true;
      onReadyRef.current();
    };

    const handleFailure = () => {
      if (disposed) return;
      disposed = true;
      const ctrl = localController;
      localController = null;
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
      lastAppliedExpressionRef.current = null;
      if (ctrl) {
        try {
          ctrl.dispose();
        } catch {
          // Ignore disposal errors during failure recovery.
        }
      }
      onFailureRef.current();
    };

    failActiveRef.current = handleFailure;

    void import('../../../packages/portrait-motion/actor.mjs')
      .then((mod) => {
        if (disposed) return;
        const initialExpression = expressionRef.current;
        const ctrl = mod.createPortrait(canvas, initialExpression, handleReady, handleFailure);
        if (disposed) {
          try {
            ctrl.dispose();
          } catch {
            // Ignore disposal errors after synchronous failure or unmount race.
          }
          return;
        }
        localController = ctrl;
        controllerRef.current = ctrl;
        lastAppliedExpressionRef.current = initialExpression;

        // If expression updated while controller was initializing, sync immediately.
        const latestExpression = expressionRef.current;
        if (latestExpression !== initialExpression) {
          lastAppliedExpressionRef.current = latestExpression;
          ctrl.setExpression(latestExpression);
        }
      })
      .catch(() => {
        handleFailure();
      });

    return () => {
      disposed = true;
      if (failActiveRef.current === handleFailure) {
        failActiveRef.current = () => {};
      }
      const ctrl = localController;
      localController = null;
      if (controllerRef.current === ctrl) {
        controllerRef.current = null;
      }
      lastAppliedExpressionRef.current = null;
      if (ctrl) {
        try {
          ctrl.dispose();
        } catch {
          // Ignore cleanup disposal errors.
        }
      }
    };
  }, []);

  // Forward expression changes to the already-mounted controller without recreating it.
  useEffect(() => {
    expressionRef.current = expression;
    const ctrl = controllerRef.current;
    if (!ctrl || lastAppliedExpressionRef.current === expression) return;
    lastAppliedExpressionRef.current = expression;
    try {
      ctrl.setExpression(expression);
    } catch {
      failActiveRef.current();
    }
  }, [expression]);

  return (
    <canvas
      ref={canvasRef}
      width={PORTRAIT_INIT_WIDTH}
      height={PORTRAIT_INIT_HEIGHT}
      className={`stage-sprite-img stage-sprite-canvas${ready ? '' : ' is-pending'}`}
      role={ready ? 'img' : undefined}
      aria-label={ready ? ariaLabel : undefined}
      aria-hidden={ready ? undefined : true}
    />
  );
}
