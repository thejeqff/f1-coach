export const DESKTOP_BREAKPOINT_PX = 1024;
export const KEYBOARD_OPEN_THRESHOLD_PX = 100;
export const KEYBOARD_CLOSE_THRESHOLD_PX = 60;
export const PINCH_ZOOM_SCALE_THRESHOLD = 1.02;

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "file",
  "range",
  "color",
  "hidden",
  "image",
]);

export interface MobileViewportSnapshot {
  innerWidth: number;
  innerHeight: number;
  clientHeight: number;
  visualHeight: number;
  visualOffsetTop: number;
  visualScale: number;
  isTextInputFocused: boolean;
}

export interface MobileViewportTrackerState {
  lastWidth: number | null;
  baselineHeight: number;
  isKeyboardOpen: boolean;
}

export interface MobileViewportResult {
  nextState: MobileViewportTrackerState;
  applyMobileLock: boolean;
  heightPx: number;
  offsetTopPx: number;
  isKeyboardOpen: boolean;
  shouldResetWindowScroll: boolean;
}

export const INITIAL_MOBILE_VIEWPORT_STATE: MobileViewportTrackerState = {
  lastWidth: null,
  baselineHeight: 0,
  isKeyboardOpen: false,
};

export function isEditableElement(
  el: { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined
): boolean {
  if (!el) return false;
  const tagName = el.tagName?.toUpperCase();
  if (tagName === "TEXTAREA" || el.isContentEditable === true) {
    return true;
  }
  if (tagName === "INPUT") {
    const inputType = (el.type ?? "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

export function computeMobileViewport(
  prevState: MobileViewportTrackerState,
  snap: MobileViewportSnapshot
): MobileViewportResult {
  if (snap.innerWidth >= DESKTOP_BREAKPOINT_PX || snap.visualScale > PINCH_ZOOM_SCALE_THRESHOLD) {
    return {
      nextState: {
        lastWidth: prevState.lastWidth,
        baselineHeight: prevState.baselineHeight,
        isKeyboardOpen: false,
      },
      applyMobileLock: false,
      heightPx: 0,
      offsetTopPx: 0,
      isKeyboardOpen: false,
      shouldResetWindowScroll: false,
    };
  }

  const layoutHeight = Math.max(snap.innerHeight, snap.clientHeight, snap.visualHeight);
  // Track orientation/viewport swaps by width only — opening a keyboard in portrait can make visualWidth > visualHeight.
  const widthChanged =
    prevState.lastWidth === null || Math.abs(snap.innerWidth - prevState.lastWidth) > 50;

  let baselineHeight: number;
  if (widthChanged) {
    baselineHeight = layoutHeight;
  } else if (
    !snap.isTextInputFocused &&
    Math.abs(layoutHeight - snap.visualHeight) < KEYBOARD_CLOSE_THRESHOLD_PX
  ) {
    baselineHeight = layoutHeight;
  } else {
    baselineHeight = Math.max(prevState.baselineHeight, layoutHeight);
  }

  const layoutDelta = Math.max(0, layoutHeight - snap.visualHeight);
  const baselineDelta = Math.max(0, baselineHeight - snap.visualHeight);
  const effectiveDelta =
    snap.isTextInputFocused || prevState.isKeyboardOpen
      ? Math.max(layoutDelta, baselineDelta)
      : layoutDelta;

  const isKeyboardOpen = prevState.isKeyboardOpen
    ? effectiveDelta > KEYBOARD_CLOSE_THRESHOLD_PX
    : effectiveDelta > KEYBOARD_OPEN_THRESHOLD_PX;

  return {
    nextState: {
      lastWidth: snap.innerWidth,
      baselineHeight,
      isKeyboardOpen,
    },
    applyMobileLock: true,
    heightPx: Math.max(1, Math.round(snap.visualHeight)),
    offsetTopPx: Math.max(0, Math.round(snap.visualOffsetTop)),
    isKeyboardOpen,
    shouldResetWindowScroll: !isKeyboardOpen,
  };
}

export function formatTextareaMirrorValue(input: string): string {
  if (!input) return "\u200b";
  if (input.endsWith("\n")) return `${input}\u200b`;
  return input;
}

export interface KeyboardEnvSnapshot {
  userAgent?: string;
  maxTouchPoints?: number;
  coarsePointer?: boolean;
}

export function isTouchOrIosKeyboard(env?: KeyboardEnvSnapshot): boolean {
  const userAgent =
    env?.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  const maxTouchPoints =
    env?.maxTouchPoints ?? (typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0);
  const coarsePointer =
    env?.coarsePointer ??
    (typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(pointer: coarse)").matches
      : false);

  if (/iPhone|iPad|iPod/i.test(userAgent)) return true;
  // iPadOS Safari reports a desktop Macintosh UA with multi-touch support
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return true;
  if (/Android|Mobile/i.test(userAgent)) return true;
  if (coarsePointer) return true;
  return false;
}

export function shouldEnterSubmitComposer(env?: KeyboardEnvSnapshot): boolean {
  return !isTouchOrIosKeyboard(env);
}

