import { useEffect } from 'react';

const OVERLAY_SELECTOR = '.fixed.inset-0, [data-modal-overlay="true"]';
const NON_KEYBOARD_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'range',
  'button',
  'submit',
  'reset',
  'file',
  'image',
  'hidden',
  'color',
]);

function isKeyboardEditableElement(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement) || !target.isConnected) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return !target.disabled;
  }
  if (target instanceof HTMLInputElement) {
    return (
      !target.disabled &&
      !target.readOnly &&
      !NON_KEYBOARD_INPUT_TYPES.has((target.type || 'text').toLowerCase())
    );
  }
  return false;
}

function isCoarsePointerMobile(): boolean {
  if (typeof window === 'undefined') return false;
  const smallViewport = window.innerWidth < 1024;
  if (!smallViewport) return false;
  const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const touchCapable = 'ontouchstart' in window || (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || touchCapable;
}

function measureTopHeaderObstruction(vvOffsetTop: number, visibleHeight: number): number {
  const headerEl = document.querySelector('header');
  if (!(headerEl instanceof HTMLElement)) return 12;
  const style = window.getComputedStyle(headerEl);
  if (style.display === 'none' || style.visibility === 'hidden') return 12;
  if (style.position !== 'fixed' && style.position !== 'sticky') return 12;
  const rect = headerEl.getBoundingClientRect();
  if (rect.height <= 0 || rect.bottom <= vvOffsetTop) return 12;
  // Ignore if header covers unreasonably large portion on tiny landscape viewports
  if (rect.bottom - vvOffsetTop > visibleHeight * 0.62) {
    return Math.round(visibleHeight * 0.28);
  }
  return Math.max(12, Math.round(rect.bottom - vvOffsetTop));
}

function findScrollableAncestorInOverlay(
  el: HTMLElement,
  overlay: HTMLElement
): HTMLElement | null {
  let curr: HTMLElement | null = el.parentElement;
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr);
    const ovY = style.overflowY;
    if (
      (ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay') &&
      curr.scrollHeight > curr.clientHeight + 2
    ) {
      return curr;
    }
    if (curr === overlay) break;
    curr = curr.parentElement;
  }
  return null;
}

export function installMobileKeyboardFocusGuard(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  let baselineHeight = Math.max(
    window.innerHeight,
    window.visualViewport?.height ?? window.innerHeight
  );
  let activeEl: HTMLElement | null = null;
  let paddedPageElement: HTMLElement | null = null;
  let savedPagePaddingBottom = '';
  let paddedModalContainer: HTMLElement | null = null;
  let savedModalPaddingBottom = '';
  let pendingTimers: number[] = [];
  let clearPaddingTimer: number | null = null;

  const clearScheduledAdjustments = () => {
    for (const id of pendingTimers) {
      window.clearTimeout(id);
    }
    pendingTimers = [];
  };

  const restoreExtraPadding = () => {
    if (paddedPageElement) {
      paddedPageElement.style.paddingBottom = savedPagePaddingBottom;
      paddedPageElement = null;
      savedPagePaddingBottom = '';
    }
    if (paddedModalContainer) {
      paddedModalContainer.style.paddingBottom = savedModalPaddingBottom;
      paddedModalContainer = null;
      savedModalPaddingBottom = '';
    }
  };

  const applyPageBottomClearance = (extraPx: number) => {
    const target = (document.querySelector('main') as HTMLElement | null) || document.body;
    if (paddedPageElement !== target) {
      if (paddedPageElement) {
        paddedPageElement.style.paddingBottom = savedPagePaddingBottom;
      }
      paddedPageElement = target;
      savedPagePaddingBottom = target.style.paddingBottom;
    }
    const basePx = Number.parseFloat(savedPagePaddingBottom || '0') || 0;
    target.style.paddingBottom = `${Math.max(basePx, extraPx)}px`;
  };

  const applyModalBottomClearance = (container: HTMLElement, extraPx: number) => {
    if (paddedModalContainer !== container) {
      if (paddedModalContainer) {
        paddedModalContainer.style.paddingBottom = savedModalPaddingBottom;
      }
      paddedModalContainer = container;
      savedModalPaddingBottom = container.style.paddingBottom;
    }
    const basePx = Number.parseFloat(savedModalPaddingBottom || '0') || 0;
    container.style.paddingBottom = `${Math.max(basePx, extraPx)}px`;
  };

  const ensureFocusedFieldVisible = (behavior: ScrollBehavior = 'smooth') => {
    if (!activeEl || !activeEl.isConnected) return;

    const vv = window.visualViewport;
    const vvTop = vv ? vv.offsetTop : 0;
    const vvHeight = vv ? vv.height : window.innerHeight;
    const measuredKeyboardDrop = Math.max(0, baselineHeight - vvHeight);
    const keyboardMeasuredOpen = measuredKeyboardDrop >= 96;
    const coarseMobile = isCoarsePointerMobile();

    if (!keyboardMeasuredOpen && !coarseMobile) {
      return;
    }

    // Reserve conservative fallback space on coarse mobile devices when browser/iframe
    // has not yet reported visualViewport height reduction.
    const estimatedFallbackKeyboard =
      !keyboardMeasuredOpen && coarseMobile
        ? Math.round(Math.min(390, Math.max(250, vvHeight * 0.45)))
        : 0;

    const keyboardOccludingInsideLayout = vv
      ? Math.max(0, window.innerHeight - (vv.height + vv.offsetTop))
      : 0;

    const effectiveBottom = vvTop + vvHeight - estimatedFallbackKeyboard - 16;
    const elRect = activeEl.getBoundingClientRect();
    const labelRoomAbove = 28;

    const enclosingOverlay = activeEl.closest<HTMLElement>(OVERLAY_SELECTOR);
    if (enclosingOverlay) {
      const scrollContainer = findScrollableAncestorInOverlay(activeEl, enclosingOverlay);
      if (!scrollContainer) return;

      const modalPaddingNeeded = Math.max(
        keyboardOccludingInsideLayout + 24,
        estimatedFallbackKeyboard > 0 ? Math.round(estimatedFallbackKeyboard * 0.75) : 0
      );
      if (modalPaddingNeeded > 0) {
        applyModalBottomClearance(scrollContainer, modalPaddingNeeded);
      }

      const containerRect = scrollContainer.getBoundingClientRect();
      const visibleTop = Math.max(vvTop + 12, containerRect.top + 10);
      const visibleBottom = Math.min(effectiveBottom, containerRect.bottom - 10);

      if (visibleBottom - visibleTop < 48) return;

      const needsUp = elRect.bottom + 14 > visibleBottom;
      const needsDown = elRect.top - labelRoomAbove < visibleTop;
      if (!needsUp && !needsDown) return;

      const bandHeight = visibleBottom - visibleTop;
      const desiredTop =
        bandHeight >= elRect.height + labelRoomAbove + 20
          ? visibleTop + labelRoomAbove + (bandHeight - labelRoomAbove - elRect.height) * 0.4
          : visibleTop + Math.max(6, (bandHeight - elRect.height) * 0.45);

      const delta = elRect.top - desiredTop;
      if (Math.abs(delta) > 6) {
        scrollContainer.scrollTo({
          top: Math.max(0, scrollContainer.scrollTop + delta),
          behavior,
        });
      }
      return;
    }

    // Main document (e.g. Company Registration & Company Login forms)
    if (document.documentElement.dataset.modalOpen === 'true') return;

    const headerObstruction = measureTopHeaderObstruction(vvTop, vvHeight);
    const visibleTop = vvTop + headerObstruction + 12;
    const bandHeight = Math.max(60, effectiveBottom - visibleTop);

    const neededPageClearance = Math.max(
      measuredKeyboardDrop + 40,
      estimatedFallbackKeyboard + 40,
      Math.round(vvHeight * 0.46)
    );
    applyPageBottomClearance(neededPageClearance);

    const updatedRect = activeEl.getBoundingClientRect();
    const needsUp = updatedRect.bottom + 14 > effectiveBottom;
    const needsDown = updatedRect.top - labelRoomAbove < visibleTop;
    if (!needsUp && !needsDown) return;

    const desiredTop =
      bandHeight >= updatedRect.height + labelRoomAbove + 24
        ? visibleTop + labelRoomAbove + (bandHeight - labelRoomAbove - updatedRect.height) * 0.38
        : visibleTop + Math.max(6, (bandHeight - updatedRect.height) * 0.42);

    const deltaY = updatedRect.top - desiredTop;
    if (Math.abs(deltaY) > 6) {
      window.scrollTo({
        top: Math.max(0, window.scrollY + deltaY),
        behavior,
      });
    }
  };

  const scheduleVisibilityPasses = () => {
    clearScheduledAdjustments();
    for (const delay of [50, 170, 340, 540]) {
      const id = window.setTimeout(() => {
        ensureFocusedFieldVisible(delay >= 340 ? 'smooth' : 'auto');
      }, delay);
      pendingTimers.push(id);
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!isKeyboardEditableElement(e.target)) return;

    if (clearPaddingTimer !== null) {
      window.clearTimeout(clearPaddingTimer);
      clearPaddingTimer = null;
    }

    activeEl = e.target;
    scheduleVisibilityPasses();
  };

  const onFocusOut = () => {
    clearScheduledAdjustments();
    if (clearPaddingTimer !== null) {
      window.clearTimeout(clearPaddingTimer);
    }
    clearPaddingTimer = window.setTimeout(() => {
      clearPaddingTimer = null;
      const focusedNow = document.activeElement;
      if (isKeyboardEditableElement(focusedNow)) {
        activeEl = focusedNow;
        return;
      }
      activeEl = null;
      restoreExtraPadding();
      baselineHeight = Math.max(
        window.innerHeight,
        window.visualViewport?.height ?? window.innerHeight
      );
    }, 180);
  };

  const onInput = (e: Event) => {
    if (activeEl && e.target === activeEl) {
      const vv = window.visualViewport;
      const vvTop = vv ? vv.offsetTop : 0;
      const vvHeight = vv ? vv.height : window.innerHeight;
      const measuredDrop = Math.max(0, baselineHeight - vvHeight);
      if (measuredDrop >= 96 || isCoarsePointerMobile()) {
        const rect = activeEl.getBoundingClientRect();
        const estKb =
          measuredDrop < 96 && isCoarsePointerMobile()
            ? Math.round(Math.min(390, Math.max(250, vvHeight * 0.45)))
            : 0;
        const safeBottom = vvTop + vvHeight - estKb - 10;
        const safeTop = vvTop + measureTopHeaderObstruction(vvTop, vvHeight) + 8;
        if (rect.bottom > safeBottom || rect.top < safeTop) {
          ensureFocusedFieldVisible('smooth');
        }
      }
    }
  };

  const onViewportResize = () => {
    const vv = window.visualViewport;
    const currentH = vv ? vv.height : window.innerHeight;

    if (!activeEl) {
      baselineHeight = Math.max(window.innerHeight, currentH);
      return;
    }

    ensureFocusedFieldVisible('smooth');
  };

  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('input', onInput, true);
  window.addEventListener('resize', onViewportResize);
  window.visualViewport?.addEventListener('resize', onViewportResize);

  return () => {
    clearScheduledAdjustments();
    if (clearPaddingTimer !== null) window.clearTimeout(clearPaddingTimer);
    restoreExtraPadding();
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('input', onInput, true);
    window.removeEventListener('resize', onViewportResize);
    window.visualViewport?.removeEventListener('resize', onViewportResize);
  };
}

export function useGlobalMobileKeyboardVisibility(): void {
  useEffect(() => {
    return installMobileKeyboardFocusGuard();
  }, []);
}
