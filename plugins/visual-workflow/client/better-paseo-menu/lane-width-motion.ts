import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing } from "react-native";
import { useReducedMotion } from "./use-reduced-motion.js";

const MOTION = { resizeMs: 220, ease: Easing.bezier(0.2, 0, 0, 1) };

interface Resize {
  from: number;
  to: number;
}

/**
 * A desktop lane's width. It eases to a new width when the user changed the
 * lanes' sizing (`sizing`: a lane collapsed or expanded, the lane width
 * switched), and takes it at once otherwise: the board resized. A change that lands
 * mid-way starts from where the lane is. No motion when reduced.
 *
 * Only the lane's clip moves: its content takes the new width at once, so a
 * list's cards lay out once, not on every frame. `moving` is true while it
 * eases, for content swapped in then to fade in.
 */
export function useLaneWidth(
  target: number,
  sizing: string,
): { width: number | Animated.Value; moving: boolean } {
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState({ target, sizing });
  const [resize, setResize] = useState<Resize | null>(null);
  // Where an easing lane is, frame by frame: the start of the next one if the target moves again.
  const now = useRef(target);
  if (reduced && resize) setResize(null);
  if (seen.target !== target || seen.sizing !== sizing) {
    setSeen({ target, sizing });
    if (seen.target !== target) {
      const eases = seen.sizing !== sizing && !reduced;
      setResize(eases ? { from: resize ? now.current : seen.target, to: target } : null);
    }
  }
  // A fresh value per resize, so its first frame draws at `from` and not where the last one ended.
  const value = useMemo(() => (resize ? new Animated.Value(resize.from) : null), [resize]);
  useEffect(() => {
    if (!resize || !value) return;
    now.current = resize.from;
    const listener = value.addListener(({ value: width }) => {
      now.current = width;
    });
    const animation = Animated.timing(value, {
      toValue: resize.to,
      duration: MOTION.resizeMs,
      easing: MOTION.ease,
      useNativeDriver: false,
    });
    animation.start(({ finished }) => {
      if (finished) setResize((current) => (current === resize ? null : current));
    });
    return () => {
      animation.stop();
      value.removeListener(listener);
    };
  }, [resize, value]);
  return { width: reduced ? target : (value ?? target), moving: !reduced && resize !== null };
}
