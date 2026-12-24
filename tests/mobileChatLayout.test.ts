import { describe, expect, it } from "vitest";
import {
  computeMobileViewport,
  formatTextareaMirrorValue,
  INITIAL_MOBILE_VIEWPORT_STATE,
  isEditableElement,
} from "../src/client/mobileViewport";

describe("computeMobileViewport", () => {
  it("locks height and translates offsetTop when iOS Safari keyboard opens without resetting window scroll", () => {
    const initial = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 740,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(initial.isKeyboardOpen).toBe(false);
    expect(initial.applyMobileLock).toBe(true);
    expect(initial.heightPx).toBe(740);
    expect(initial.offsetTopPx).toBe(0);
    expect(initial.shouldResetWindowScroll).toBe(true);

    const open = computeMobileViewport(initial.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 380,
      visualOffsetTop: 220,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(open.applyMobileLock).toBe(true);
    expect(open.heightPx).toBe(380);
    expect(open.offsetTopPx).toBe(220);
    expect(open.isKeyboardOpen).toBe(true);
    expect(open.shouldResetWindowScroll).toBe(false);
  });

  it("keeps keyboard state open across predictive text bar resize via hysteresis", () => {
    const initial = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 740,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    const opened = computeMobileViewport(initial.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 380,
      visualOffsetTop: 180,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(opened.isKeyboardOpen).toBe(true);

    // Predictive bar toggled off: height increases from 380 -> 420 (still 320px below baseline 740)
    const predictiveOff = computeMobileViewport(opened.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 420,
      visualOffsetTop: 140,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(predictiveOff.isKeyboardOpen).toBe(true);
    expect(predictiveOff.shouldResetWindowScroll).toBe(false);

    // Hysteresis zone: delta = 75px (> 60 close threshold) keeps it open
    const hysteresis = computeMobileViewport(opened.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 665,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(hysteresis.isKeyboardOpen).toBe(true);
  });

  it("closes keyboard state and resets window scroll when iOS Safari keyboard dismisses", () => {
    const opened = computeMobileViewport(
      { lastWidth: 390, baselineHeight: 740, isKeyboardOpen: false },
      {
        innerWidth: 390,
        innerHeight: 740,
        clientHeight: 740,
        visualHeight: 380,
        visualOffsetTop: 220,
        visualScale: 1,
        isTextInputFocused: true,
      }
    );
    expect(opened.isKeyboardOpen).toBe(true);

    const closed = computeMobileViewport(opened.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 740,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(closed.isKeyboardOpen).toBe(false);
    expect(closed.heightPx).toBe(740);
    expect(closed.offsetTopPx).toBe(0);
    expect(closed.shouldResetWindowScroll).toBe(true);
  });

  it("ignores iOS Safari URL bar shrink when no text input is focused", () => {
    const initial = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 740,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    const urlBarResize = computeMobileViewport(initial.nextState, {
      innerWidth: 390,
      innerHeight: 740,
      clientHeight: 740,
      visualHeight: 675,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(urlBarResize.isKeyboardOpen).toBe(false);
    expect(urlBarResize.heightPx).toBe(675);
  });

  it("detects Android Chrome resizes-content keyboard by preserving baseline height", () => {
    const initial = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 393,
      innerHeight: 800,
      clientHeight: 800,
      visualHeight: 800,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(initial.nextState.baselineHeight).toBe(800);

    // Even when visualHeight (360) drops below innerWidth (393), width stayed constant so baseline must persist
    const androidOpen = computeMobileViewport(initial.nextState, {
      innerWidth: 393,
      innerHeight: 360,
      clientHeight: 360,
      visualHeight: 360,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(androidOpen.nextState.baselineHeight).toBe(800);
    expect(androidOpen.isKeyboardOpen).toBe(true);
    expect(androidOpen.shouldResetWindowScroll).toBe(false);

    const androidMid = computeMobileViewport(androidOpen.nextState, {
      innerWidth: 393,
      innerHeight: 460,
      clientHeight: 460,
      visualHeight: 460,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: true,
    });
    expect(androidMid.nextState.baselineHeight).toBe(800);
    expect(androidMid.isKeyboardOpen).toBe(true);

    const androidClosed = computeMobileViewport(androidMid.nextState, {
      innerWidth: 393,
      innerHeight: 800,
      clientHeight: 800,
      visualHeight: 800,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(androidClosed.isKeyboardOpen).toBe(false);
    expect(androidClosed.shouldResetWindowScroll).toBe(true);
  });

  it("resets baselineHeight on orientation change when width changes significantly", () => {
    const portrait = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 393,
      innerHeight: 852,
      clientHeight: 852,
      visualHeight: 852,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(portrait.nextState.baselineHeight).toBe(852);

    const landscape = computeMobileViewport(portrait.nextState, {
      innerWidth: 852,
      innerHeight: 393,
      clientHeight: 393,
      visualHeight: 393,
      visualOffsetTop: 0,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(landscape.nextState.baselineHeight).toBe(393);
    expect(landscape.nextState.lastWidth).toBe(852);
    expect(landscape.isKeyboardOpen).toBe(false);
  });

  it("disables mobile lock on desktop viewports and during pinch-zoom", () => {
    const desktop = computeMobileViewport(
      { lastWidth: 390, baselineHeight: 844, isKeyboardOpen: true },
      {
        innerWidth: 1280,
        innerHeight: 720,
        clientHeight: 720,
        visualHeight: 720,
        visualOffsetTop: 0,
        visualScale: 1,
        isTextInputFocused: true,
      }
    );
    expect(desktop.applyMobileLock).toBe(false);
    expect(desktop.isKeyboardOpen).toBe(false);

    const zoomed = computeMobileViewport(
      { lastWidth: 390, baselineHeight: 844, isKeyboardOpen: true },
      {
        innerWidth: 390,
        innerHeight: 844,
        clientHeight: 844,
        visualHeight: 560,
        visualOffsetTop: 120,
        visualScale: 1.5,
        isTextInputFocused: true,
      }
    );
    expect(zoomed.applyMobileLock).toBe(false);
    expect(zoomed.isKeyboardOpen).toBe(false);
  });

  it("clamps negative visualOffsetTop from rubber-band overscroll to 0", () => {
    const res = computeMobileViewport(INITIAL_MOBILE_VIEWPORT_STATE, {
      innerWidth: 390,
      innerHeight: 844,
      clientHeight: 844,
      visualHeight: 844,
      visualOffsetTop: -32,
      visualScale: 1,
      isTextInputFocused: false,
    });
    expect(res.offsetTopPx).toBe(0);
  });
});

describe("isEditableElement", () => {
  it("recognizes textareas, text inputs, and contentEditable elements", () => {
    expect(isEditableElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableElement({ tagName: "textarea" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isEditableElement({ tagName: "DIV", isContentEditable: true })).toBe(true);
  });

  it("excludes non-text inputs, buttons, plain elements, and nullish values", () => {
    expect(isEditableElement({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "radio" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "button" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "submit" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "file" })).toBe(false);
    expect(isEditableElement({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableElement({ tagName: "DIV" })).toBe(false);
    expect(isEditableElement(null)).toBe(false);
    expect(isEditableElement(undefined)).toBe(false);
  });
});

describe("formatTextareaMirrorValue", () => {
  it("preserves height for empty strings and trailing newlines using zero-width space", () => {
    expect(formatTextareaMirrorValue("")).toBe("\u200b");
    expect(formatTextareaMirrorValue("hello")).toBe("hello");
    expect(formatTextareaMirrorValue("line 1\n")).toBe("line 1\n\u200b");
    expect(formatTextareaMirrorValue("line 1\nline 2")).toBe("line 1\nline 2");
  });
});

import {
  isTouchOrIosKeyboard,
  shouldEnterSubmitComposer,
} from "../src/client/mobileViewport";

describe("isTouchOrIosKeyboard / shouldEnterSubmitComposer", () => {
  it("disables Enter-to-send on iPhone, iPad, iPod, and iPadOS desktop-UA", () => {
    expect(
      isTouchOrIosKeyboard({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)",
        maxTouchPoints: 5,
        coarsePointer: true,
      })
    ).toBe(true);
    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)",
        maxTouchPoints: 5,
        coarsePointer: true,
      })
    ).toBe(false);

    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
        maxTouchPoints: 5,
        coarsePointer: true,
      })
    ).toBe(false);

    // iPadOS Safari reports Macintosh UA with maxTouchPoints > 1
    expect(
      isTouchOrIosKeyboard({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
        coarsePointer: false,
      })
    ).toBe(true);
    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        maxTouchPoints: 5,
        coarsePointer: false,
      })
    ).toBe(false);
  });

  it("disables Enter-to-send on Android mobile and coarse-pointer devices", () => {
    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
        maxTouchPoints: 5,
        coarsePointer: true,
      })
    ).toBe(false);

    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (X11; Linux x86_64)",
        maxTouchPoints: 0,
        coarsePointer: true,
      })
    ).toBe(false);
  });

  it("keeps Enter-to-send enabled on non-touch desktop browsers", () => {
    expect(
      isTouchOrIosKeyboard({
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
        maxTouchPoints: 0,
        coarsePointer: false,
      })
    ).toBe(false);
    expect(
      shouldEnterSubmitComposer({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0",
        maxTouchPoints: 0,
        coarsePointer: false,
      })
    ).toBe(true);
  });
});
