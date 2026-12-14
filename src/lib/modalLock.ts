import { useEffect } from 'react';

const OVERLAY_SELECTOR = '.fixed.inset-0, [data-modal-overlay="true"]';
const BG_LOCK_ATTR = 'data-modal-bg-locked';
const MODAL_OPEN_ATTR = 'modalOpen';

function isElementVisibleAsOverlay(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.hasAttribute('hidden')) return false;

  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  return true;
}

function compareOverlayStackOrder(a: HTMLElement, b: HTMLElement): number {
  if (a === b) return 0;
  if (a.contains(b)) return -1;
  if (b.contains(a)) return 1;

  const zA = Number.parseInt(window.getComputedStyle(a).zIndex || '0', 10) || 0;
  const zB = Number.parseInt(window.getComputedStyle(b).zIndex || '0', 10) || 0;
  if (zA !== zB) return zA - zB;

  const pos = a.compareDocumentPosition(b);
  if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
  if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
  return 0;
}

export function findActiveModalOverlays(root: ParentNode = document): HTMLElement[] {
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR));
  const active = candidates.filter(isElementVisibleAsOverlay);
  active.sort(compareOverlayStackOrder);
  return active;
}

export function computeBackgroundSiblingsToLock(
  topOverlay: HTMLElement,
  stopAt: HTMLElement | null = document.body
): Set<HTMLElement> {
  const toLock = new Set<HTMLElement>();
  let current: HTMLElement | null = topOverlay;

  while (current && current !== stopAt && current !== document.documentElement) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;

    const children = Array.from(parent.children);
    for (const child of children) {
      if (child === current) continue;
      if (!(child instanceof HTMLElement)) continue;
      const tag = child.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
      toLock.add(child);
    }

    current = parent;
  }

  return toLock;
}

function setElementInert(el: HTMLElement, inert: boolean): void {
  const inertTarget = el as HTMLElement & { inert?: boolean };
  if (inert) {
    el.setAttribute(BG_LOCK_ATTR, 'true');
    if (typeof inertTarget.inert === 'boolean') {
      inertTarget.inert = true;
    } else {
      el.setAttribute('inert', '');
    }
  } else {
    el.removeAttribute(BG_LOCK_ATTR);
    if (typeof inertTarget.inert === 'boolean') {
      inertTarget.inert = false;
    } else {
      el.removeAttribute('inert');
    }
  }
}

function canAncestorConsumeVerticalScroll(
  startNode: EventTarget | null,
  boundaryOverlay: HTMLElement,
  deltaY: number
): boolean {
  let node: Node | null = startNode instanceof Node ? startNode : null;

  while (node && node !== boundaryOverlay) {
    if (node instanceof HTMLElement) {
      const style = window.getComputedStyle(node);
      const ovY = style.overflowY;
      const scrollableY =
        (ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay') &&
        node.scrollHeight > node.clientHeight + 1;

      if (scrollableY) {
        const canScrollUp = node.scrollTop > 0;
        const canScrollDown = node.scrollTop + node.clientHeight < node.scrollHeight - 1;
        if (deltaY > 0 && canScrollUp) return true;
        if (deltaY < 0 && canScrollDown) return true;
        if (deltaY === 0 && (canScrollUp || canScrollDown)) return true;
      }
    }
    node = node.parentNode;
  }

  return false;
}

function hasScrollableHorizontalAncestor(
  startNode: EventTarget | null,
  boundaryOverlay: HTMLElement
): boolean {
  let node: Node | null = startNode instanceof Node ? startNode : null;

  while (node && node !== boundaryOverlay) {
    if (node instanceof HTMLElement) {
      const style = window.getComputedStyle(node);
      const ovX = style.overflowX;
      if (
        (ovX === 'auto' || ovX === 'scroll' || ovX === 'overlay') &&
        node.scrollWidth > node.clientWidth + 1
      ) {
        return true;
      }
    }
    node = node.parentNode;
  }

  return false;
}

function isInteractiveRangeInput(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement && target.type === 'range';
}

function isTargetInsideOverlay(target: EventTarget | null, overlay: HTMLElement): boolean {
  return target instanceof Node && overlay.contains(target);
}

interface SavedPageStyles {
  scrollY: number;
  htmlOverflow: string;
  htmlOverscroll: string;
  bodyOverflow: string;
  bodyOverscroll: string;
  bodyPosition: string;
  bodyTop: string;
  bodyLeft: string;
  bodyRight: string;
  bodyWidth: string;
  bodyTouchAction: string;
}

export function installGlobalModalLock(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  let activeTopOverlay: HTMLElement | null = null;
  let lockedElements = new Set<HTMLElement>();
  let savedStyles: SavedPageStyles | null = null;

  let touchStartX = 0;
  let touchStartY = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;

  const lockPageScroll = () => {
    if (savedStyles) return;
    const html = document.documentElement;
    const body = document.body;
    const scrollY = window.scrollY || window.pageYOffset || 0;

    savedStyles = {
      scrollY,
      htmlOverflow: html.style.overflow,
      htmlOverscroll: html.style.overscrollBehavior,
      bodyOverflow: body.style.overflow,
      bodyOverscroll: body.style.overscrollBehavior,
      bodyPosition: body.style.position,
      bodyTop: body.style.top,
      bodyLeft: body.style.left,
      bodyRight: body.style.right,
      bodyWidth: body.style.width,
      bodyTouchAction: body.style.touchAction,
    };

    html.dataset[MODAL_OPEN_ATTR] = 'true';
    html.style.overflow = 'hidden';
    html.style.overscrollBehavior = 'none';

    body.style.overflow = 'hidden';
    body.style.overscrollBehavior = 'none';
    body.style.touchAction = 'none';
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
  };

  const unlockPageScroll = () => {
    if (!savedStyles) return;
    const prev = savedStyles;
    savedStyles = null;

    const html = document.documentElement;
    const body = document.body;

    delete html.dataset[MODAL_OPEN_ATTR];
    html.style.overflow = prev.htmlOverflow;
    html.style.overscrollBehavior = prev.htmlOverscroll;

    body.style.overflow = prev.bodyOverflow;
    body.style.overscrollBehavior = prev.bodyOverscroll;
    body.style.touchAction = prev.bodyTouchAction;
    body.style.position = prev.bodyPosition;
    body.style.top = prev.bodyTop;
    body.style.left = prev.bodyLeft;
    body.style.right = prev.bodyRight;
    body.style.width = prev.bodyWidth;

    window.scrollTo(0, prev.scrollY);
  };

  const syncModalIsolation = () => {
    const rootEl = document.getElementById('root') || document.body;
    const overlays = findActiveModalOverlays(rootEl);
    const nextTop = overlays.length > 0 ? overlays[overlays.length - 1] : null;
    activeTopOverlay = nextTop;

    if (nextTop) {
      lockPageScroll();

      const desiredLocked = computeBackgroundSiblingsToLock(nextTop, document.body);
      for (const el of lockedElements) {
        if (!desiredLocked.has(el)) {
          setElementInert(el, false);
        }
      }
      for (const el of desiredLocked) {
        if (!lockedElements.has(el)) {
          setElementInert(el, true);
        }
      }
      lockedElements = desiredLocked;

      const activeEl = document.activeElement;
      if (
        activeEl instanceof HTMLElement &&
        activeEl !== document.body &&
        activeEl !== document.documentElement &&
        !nextTop.contains(activeEl)
      ) {
        activeEl.blur();
      }
    } else {
      for (const el of lockedElements) {
        setElementInert(el, false);
      }
      lockedElements.clear();
      unlockPageScroll();
    }
  };

  const onTouchStart = (e: TouchEvent) => {
    if (e.touches.length > 0) {
      touchStartX = e.touches[0].clientX;
      touchStartY = e.touches[0].clientY;
      lastTouchX = touchStartX;
      lastTouchY = touchStartY;
    }
    if (!activeTopOverlay) return;
    if (!isTargetInsideOverlay(e.target, activeTopOverlay)) {
      if (e.cancelable) e.preventDefault();
    }
  };

  const onTouchMove = (e: TouchEvent) => {
    if (!activeTopOverlay) return;
    const target = e.target;

    if (!isTargetInsideOverlay(target, activeTopOverlay)) {
      if (e.cancelable) e.preventDefault();
      return;
    }

    if (e.touches.length > 1) {
      if (
        target === activeTopOverlay ||
        (target instanceof HTMLElement && target.getAttribute('role') === 'presentation')
      ) {
        if (e.cancelable) e.preventDefault();
      }
      return;
    }

    if (e.touches.length !== 1) return;
    if (isInteractiveRangeInput(target)) return;

    const touch = e.touches[0];
    const dx = touch.clientX - lastTouchX;
    const dy = touch.clientY - lastTouchY;
    const totalDx = touch.clientX - touchStartX;
    const totalDy = touch.clientY - touchStartY;
    lastTouchX = touch.clientX;
    lastTouchY = touch.clientY;

    const movingMostlyHorizontally = Math.abs(totalDx) > Math.abs(totalDy) * 1.15 && Math.abs(dx) > 0;
    if (movingMostlyHorizontally && hasScrollableHorizontalAncestor(target, activeTopOverlay)) {
      return;
    }

    if (!canAncestorConsumeVerticalScroll(target, activeTopOverlay, dy)) {
      if (e.cancelable) e.preventDefault();
    }
  };

  const onWheel = (e: WheelEvent) => {
    if (!activeTopOverlay) return;
    const target = e.target;
    if (!isTargetInsideOverlay(target, activeTopOverlay)) {
      if (e.cancelable) e.preventDefault();
      return;
    }

    // wheel deltaY > 0 means scrolling down (equivalent to finger dragging up -> negative touch deltaY)
    const canVertical =
      Math.abs(e.deltaY) > 0 && canAncestorConsumeVerticalScroll(target, activeTopOverlay, -e.deltaY);
    const canHorizontal =
      Math.abs(e.deltaX) > 0 && hasScrollableHorizontalAncestor(target, activeTopOverlay);

    if (!canVertical && !canHorizontal) {
      if (e.cancelable) e.preventDefault();
    }
  };

  const blockOutsidePointerEvent = (e: Event) => {
    if (!activeTopOverlay) return;
    if (!isTargetInsideOverlay(e.target, activeTopOverlay)) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
    }
  };

  const onFocusIn = (e: FocusEvent) => {
    if (!activeTopOverlay) return;
    const target = e.target;
    if (
      target instanceof HTMLElement &&
      target !== document.body &&
      target !== document.documentElement &&
      !activeTopOverlay.contains(target)
    ) {
      target.blur();
    }
  };

  document.addEventListener('touchstart', onTouchStart, { passive: false, capture: true });
  document.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
  document.addEventListener('wheel', onWheel, { passive: false, capture: true });
  document.addEventListener('pointerdown', blockOutsidePointerEvent, { passive: false, capture: true });
  document.addEventListener('mousedown', blockOutsidePointerEvent, { passive: false, capture: true });
  document.addEventListener('click', blockOutsidePointerEvent, { passive: false, capture: true });
  document.addEventListener('focusin', onFocusIn, { capture: true });

  const observeTarget = document.getElementById('root') || document.body;
  const observer = new MutationObserver(() => {
    syncModalIsolation();
  });
  observer.observe(observeTarget, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'aria-hidden', 'aria-modal', 'data-modal-overlay', 'hidden'],
  });

  syncModalIsolation();

  return () => {
    observer.disconnect();
    document.removeEventListener('touchstart', onTouchStart, { capture: true });
    document.removeEventListener('touchmove', onTouchMove, { capture: true });
    document.removeEventListener('wheel', onWheel, { capture: true });
    document.removeEventListener('pointerdown', blockOutsidePointerEvent, { capture: true });
    document.removeEventListener('mousedown', blockOutsidePointerEvent, { capture: true });
    document.removeEventListener('click', blockOutsidePointerEvent, { capture: true });
    document.removeEventListener('focusin', onFocusIn, { capture: true });

    for (const el of lockedElements) {
      setElementInert(el, false);
    }
    lockedElements.clear();
    activeTopOverlay = null;
    unlockPageScroll();
  };
}

export function useGlobalModalTouchLock(): void {
  useEffect(() => {
    return installGlobalModalLock();
  }, []);
}
