import { useEffect } from 'react';

const NOTICE_SELECTOR = '[data-notice-scroll="true"]';
const OVERLAY_SELECTOR = '.fixed.inset-0, [data-modal-overlay="true"]';

function isElementDisplayed(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (el.closest('[aria-hidden="true"]')) return false;
  if (el.hasAttribute('hidden')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return el.getClientRects().length > 0;
}

function findScrollableModalContainer(el: HTMLElement, boundaryOverlay: HTMLElement): HTMLElement | null {
  let curr: HTMLElement | null = el.parentElement;
  while (curr && curr !== document.body && curr !== document.documentElement) {
    const style = window.getComputedStyle(curr);
    const ovY = style.overflowY;
    const canScroll =
      (ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay') &&
      curr.scrollHeight > curr.clientHeight + 2;
    if (canScroll) {
      return curr;
    }
    if (curr === boundaryOverlay) break;
    curr = curr.parentElement;
  }
  return null;
}

function measureFixedHeaderOffset(): number {
  const headerEl = document.querySelector('header');
  if (!(headerEl instanceof HTMLElement)) return 72;
  const style = window.getComputedStyle(headerEl);
  if (style.position !== 'fixed' && style.position !== 'sticky') {
    return 16;
  }
  const rect = headerEl.getBoundingClientRect();
  return Math.max(16, Math.min(220, Math.ceil(rect.height)));
}

export function scrollToNoticeElement(targetEl: HTMLElement | null): void {
  if (!targetEl || !isElementDisplayed(targetEl)) return;

  const enclosingOverlay = targetEl.closest<HTMLElement>(OVERLAY_SELECTOR);
  if (enclosingOverlay) {
    const scrollContainer = findScrollableModalContainer(targetEl, enclosingOverlay);
    if (scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const elRect = targetEl.getBoundingClientRect();
      const desiredTop = Math.max(
        0,
        Math.round(scrollContainer.scrollTop + (elRect.top - containerRect.top) - 16)
      );
      scrollContainer.scrollTo({ top: desiredTop, behavior: 'smooth' });
      return;
    }
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }

  // Page-level notice: wait briefly if a closing modal is unlocking body scroll on the same tick
  const runPageScroll = (retriesLeft: number) => {
    if (!targetEl.isConnected || !isElementDisplayed(targetEl)) return;
    if (document.documentElement.dataset.modalOpen === 'true' && retriesLeft > 0) {
      window.setTimeout(() => runPageScroll(retriesLeft - 1), 35);
      return;
    }

    const headerOffset = measureFixedHeaderOffset();
    const elRect = targetEl.getBoundingClientRect();
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const targetY = Math.min(
      maxScroll,
      Math.max(0, Math.round(window.scrollY + elRect.top - headerOffset - 16))
    );

    if (Math.abs(window.scrollY - targetY) >= 4 || elRect.top < headerOffset + 4) {
      window.scrollTo({ top: targetY, behavior: 'smooth' });
    }
  };

  runPageScroll(8);
}

export function installGlobalNoticeAutoScroll(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const seenSignatures = new WeakMap<HTMLElement, string>();
  let pendingRaf1: number | null = null;
  let pendingRaf2: number | null = null;
  let queuedTarget: HTMLElement | null = null;

  const scheduleNoticeScroll = (el: HTMLElement) => {
    queuedTarget = el;
    if (pendingRaf1 !== null) {
      window.cancelAnimationFrame(pendingRaf1);
      pendingRaf1 = null;
    }
    if (pendingRaf2 !== null) {
      window.cancelAnimationFrame(pendingRaf2);
      pendingRaf2 = null;
    }

    pendingRaf1 = window.requestAnimationFrame(() => {
      pendingRaf1 = null;
      pendingRaf2 = window.requestAnimationFrame(() => {
        pendingRaf2 = null;
        const target = queuedTarget;
        queuedTarget = null;
        if (target && target.isConnected) {
          scrollToNoticeElement(target);
        }
      });
    });
  };

  const inspectCandidate = (el: HTMLElement): boolean => {
    if (el.getAttribute('data-notice-scroll') !== 'true') return false;
    if (!isElementDisplayed(el)) return false;
    const tick = el.getAttribute('data-notice-tick') ?? '';
    const text = (el.textContent ?? '').trim();
    if (!text) return false;
    const sig = `${tick}|${text}`;
    if (seenSignatures.get(el) === sig) return false;
    seenSignatures.set(el, sig);
    scheduleNoticeScroll(el);
    return true;
  };

  const observeTarget = document.getElementById('root') || document.body;
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'childList') {
        for (const node of Array.from(m.addedNodes)) {
          if (!(node instanceof HTMLElement)) continue;
          if (inspectCandidate(node)) continue;
          const nested = node.querySelectorAll<HTMLElement>(NOTICE_SELECTOR);
          for (const child of Array.from(nested)) {
            inspectCandidate(child);
          }
        }
        if (m.target instanceof HTMLElement) {
          const ancestorNotice = m.target.closest<HTMLElement>(NOTICE_SELECTOR);
          if (ancestorNotice) inspectCandidate(ancestorNotice);
        }
      } else if (m.type === 'characterData') {
        const parentEl = m.target.parentElement;
        const ancestorNotice = parentEl?.closest<HTMLElement>(NOTICE_SELECTOR);
        if (ancestorNotice) inspectCandidate(ancestorNotice);
      } else if (m.type === 'attributes' && m.target instanceof HTMLElement) {
        inspectCandidate(m.target);
      }
    }
  });

  observer.observe(observeTarget, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['data-notice-tick', 'data-notice-scroll'],
  });

  return () => {
    observer.disconnect();
    if (pendingRaf1 !== null) window.cancelAnimationFrame(pendingRaf1);
    if (pendingRaf2 !== null) window.cancelAnimationFrame(pendingRaf2);
  };
}

export function useGlobalNoticeAutoScroll(): void {
  useEffect(() => {
    return installGlobalNoticeAutoScroll();
  }, []);
}
