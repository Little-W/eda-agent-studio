import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, useWindowDimensions } from "react-native";

type Platform = PluginScreenProps["layout"]["platform"];
const detailMotion = Easing.bezier(0.2, 0, 0, 1);
const fill = { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 } as const;

function useReduceMotion(platform: Platform) {
  const [reduced, setReduced] = useState(
    () =>
      platform === "web" &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    if (platform === "web") {
      if (typeof window.matchMedia !== "function") return;
      const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
      const sync = () => setReduced(preference.matches);
      preference.addEventListener("change", sync);
      return () => preference.removeEventListener("change", sync);
    }
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (live) setReduced(value);
      return value;
    });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, [platform]);
  return reduced;
}

export function WorkflowTaskSlide({
  width,
  platform,
  close,
  children,
  backgroundColor,
}: {
  width: number;
  platform: Platform;
  close: () => void;
  children: (requestClose: () => void) => ReactNode;
  backgroundColor: string;
}) {
  const reduced = useReduceMotion(platform);
  const { width: windowWidth } = useWindowDimensions();
  const slide = useRef(new Animated.Value(1)).current;
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const animate = useCallback(
    (toValue: number, done?: () => void) => {
      running.current?.stop();
      if (reduced) {
        slide.setValue(toValue);
        done?.();
        return;
      }
      const animation = Animated.timing(slide, {
        toValue,
        duration: toValue === 0 ? 250 : 195,
        easing: detailMotion,
        useNativeDriver: platform !== "web",
      });
      running.current = animation;
      animation.start(({ finished }) => {
        if (finished) done?.();
      });
    },
    [platform, reduced, slide],
  );
  const requestClose = useCallback(() => animate(1, close), [animate, close]);
  useEffect(() => {
    animate(0);
    return () => running.current?.stop();
  }, [animate]);
  useEffect(() => {
    if (platform !== "web") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      requestClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [platform, requestClose]);
  const style = useMemo(
    () => ({
      ...fill,
      zIndex: 1,
      backgroundColor,
      transform: [
        {
          translateX: slide.interpolate({
            inputRange: [0, 1],
            outputRange: [0, width || windowWidth],
          }),
        },
      ],
    }),
    [backgroundColor, slide, width, windowWidth],
  );
  return (
    <Animated.View style={style} testID="workflow-task-detail-page">
      {children(requestClose)}
    </Animated.View>
  );
}
