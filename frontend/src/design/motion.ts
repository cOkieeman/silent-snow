import { useEffect, useRef, useState } from 'react';
import type { Transition, Variants } from 'motion/react';

/**
 * Shared Motion presets and unified reduced-motion resolver for 《哀鸿 · 雪落无声》.
 *
 * Restraint rules:
 * - Only animate GPU-composited properties (`opacity`, `transform`).
 * - Keep transitions short, directional, and interruptible.
 * - Both system `prefers-reduced-motion` and app preference flow through one resolver.
 */

export type MotionPreference = 'system' | 'full' | 'reduced';

export const EASE_MAC = [0.22, 1, 0.36, 1] as const;
export const EASE_FADE = [0.25, 0.1, 0.25, 1] as const;

export const TRANSITION_TAP: Transition = {
  duration: 0.11,
  ease: EASE_MAC
};

export const TRANSITION_PANEL: Transition = {
  duration: 0.22,
  ease: EASE_MAC
};

export const TRANSITION_SPRITE: Transition = {
  duration: 0.22,
  ease: EASE_FADE
};

export const TRANSITION_SCENE: Transition = {
  duration: 0.36,
  ease: EASE_MAC
};

export const TRANSITION_CG: Transition = {
  duration: 0.44,
  ease: EASE_MAC
};

export const TRANSITION_PLAQUE: Transition = {
  duration: 0.32,
  ease: EASE_MAC
};

export const backdropVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: 0.18, ease: EASE_FADE } },
  exit: { opacity: 0, transition: { duration: 0.15, ease: EASE_FADE } }
};

export const dialogVariants: Variants = {
  hidden: { opacity: 0, scale: 0.96, y: 6 },
  visible: { opacity: 1, scale: 1, y: 0, transition: TRANSITION_PANEL },
  exit: { opacity: 0, scale: 0.97, y: 4, transition: { duration: 0.15, ease: EASE_FADE } }
};

export const drawerRightVariants: Variants = {
  hidden: { opacity: 0.85, x: 28 },
  visible: { opacity: 1, x: 0, transition: TRANSITION_PANEL },
  exit: { opacity: 0, x: 24, transition: { duration: 0.16, ease: EASE_FADE } }
};

export const drawerLeftVariants: Variants = {
  hidden: { opacity: 0.85, x: -28 },
  visible: { opacity: 1, x: 0, transition: TRANSITION_PANEL },
  exit: { opacity: 0, x: -24, transition: { duration: 0.16, ease: EASE_FADE } }
};

export const sheetUpVariants: Variants = {
  hidden: { opacity: 0, y: 20 },
  visible: { opacity: 1, y: 0, transition: TRANSITION_PANEL },
  exit: { opacity: 0, y: 16, transition: { duration: 0.16, ease: EASE_FADE } }
};

export const cgFrameVariants: Variants = {
  hidden: { opacity: 0, scale: 0.965 },
  visible: { opacity: 1, scale: 1, transition: TRANSITION_CG },
  exit: { opacity: 0, scale: 0.985, transition: { duration: 0.18, ease: EASE_FADE } }
};

export const plaqueVariants: Variants = {
  hidden: { opacity: 0, y: -10 },
  visible: { opacity: 1, y: 0, transition: TRANSITION_PLAQUE },
  exit: { opacity: 0, y: -6, transition: { duration: 0.24, ease: EASE_FADE } }
};

export const pillPopVariants: Variants = {
  hidden: { opacity: 0, y: 8, scale: 0.96 },
  visible: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.18, ease: EASE_MAC } },
  exit: { opacity: 0, y: 6, scale: 0.97, transition: { duration: 0.14, ease: EASE_FADE } }
};

export function useSystemReducedMotion(): boolean {
  const [prefersReduced, setPrefersReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setPrefersReduced(e.matches);
    setPrefersReduced(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return prefersReduced;
}

export function resolveEffectiveReducedMotion(
  preference: MotionPreference | undefined,
  legacyReducedMotion: boolean,
  systemPrefersReduced: boolean
): boolean {
  if (preference === 'reduced') return true;
  if (preference === 'full') return false;
  if (preference === 'system') return systemPrefersReduced;
  return legacyReducedMotion || systemPrefersReduced;
}

/**
 * Captures the focused trigger element when a controlled Radix Dialog / AlertDialog
 * opens and returns a ref-backed handler that restores focus cleanly on Escape / close
 * (even when rendered without `<Dialog.Trigger>`).
 */
export function useRestoreFocus(open: boolean) {
  const triggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (open && !wasOpenRef.current && typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      triggerRef.current = active;
    }
  }

  useEffect(() => {
    const prev = wasOpenRef.current;
    wasOpenRef.current = open;
    if (prev && !open) {
      const target = triggerRef.current;
      triggerRef.current = null;
      if (target && target.isConnected) {
        window.requestAnimationFrame(() => {
          if (target.isConnected) {
            target.focus({ preventScroll: true });
          }
        });
      }
    }
  }, [open]);

  const handleCloseAutoFocus = (e: Event) => {
    const target = triggerRef.current;
    if (target && target.isConnected) {
      e.preventDefault();
      target.focus({ preventScroll: true });
      triggerRef.current = null;
    }
  };

  return { handleCloseAutoFocus };
}
