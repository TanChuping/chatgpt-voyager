import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TimelineManager } from '../manager';

type Navigation = {
  scrollContainer: HTMLElement;
  scrollMode: 'flow' | 'jump';
  activeTurnId: string | null;
  smoothScrollTo: (target: HTMLElement, duration: number, id: string) => void;
  updateActiveDotUI: () => void;
  syncTimelineTrackToMain: () => void;
  scheduleScrollSync: () => void;
  recalculateAndRenderMarkers: () => void;
  setupEventListeners: () => void;
  handleStarredMessageNavigation: () => void;
  markerMap: Map<string, { id: string; element: HTMLElement }>;
  markers: Array<{ id: string; element: HTMLElement }>;
  computeActiveByScroll: () => void;
  refreshForThreadChange: () => void;
  refreshCriticalElementsFromDocument: () => boolean;
  ui: { timelineBar: HTMLElement | null };
};

function harness() {
  const manager = new TimelineManager();
  const nav = manager as unknown as Navigation;
  const scroller = document.createElement('div');
  document.body.appendChild(scroller);
  Object.defineProperties(scroller, {
    scrollHeight: { value: 10000 },
    clientHeight: { value: 600 },
  });
  scroller.scrollTo = vi.fn(({ top }: ScrollToOptions) => {
    scroller.scrollTop = top ?? 0;
  }) as typeof scroller.scrollTo;
  nav.scrollContainer = scroller;
  nav.scrollMode = 'flow';
  nav.updateActiveDotUI = vi.fn();
  nav.syncTimelineTrackToMain = vi.fn();
  nav.scheduleScrollSync = vi.fn();
  nav.recalculateAndRenderMarkers = vi.fn();
  nav.refreshCriticalElementsFromDocument = vi.fn(() => false);
  const target = (top: number) => {
    const el = document.createElement('div');
    scroller.appendChild(el);
    vi.spyOn(el, 'getBoundingClientRect').mockImplementation(
      () => ({ top: top - scroller.scrollTop }) as DOMRect,
    );
    return el;
  };
  return { manager, nav, scroller, target };
}

describe('timeline navigation ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // jsdom lacks CSS.escape; these fixtures only use simple identifier keys.
    vi.stubGlobal('CSS', { ...globalThis.CSS, escape: (value: string) => value });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    history.replaceState(null, '', '/');
    document.body.innerHTML = '';
  });

  it('a new jump cancels the previous overshoot and correction', () => {
    const { manager, nav, scroller, target } = harness();
    nav.smoothScrollTo(target(5000), 600, 'old');
    vi.advanceTimersByTime(80);
    nav.smoothScrollTo(target(1000), 0, 'latest');
    vi.advanceTimersByTime(2000);
    expect(scroller.scrollTop).toBe(1000);
    expect(nav.activeTurnId).toBe('latest');
    manager.destroy();
  });

  it('destroying a manager cancels its pending scroll writes', () => {
    const { manager, nav, scroller, target } = harness();
    nav.smoothScrollTo(target(5000), 600, 'old');
    manager.destroy();
    scroller.scrollTop = 123;
    vi.advanceTimersByTime(2000);
    expect(scroller.scrollTop).toBe(123);
  });

  it('waits for delayed virtual layout measurement instead of accepting three early frames', () => {
    const { manager, nav, scroller, target } = harness();
    let top = 1000;
    const el = target(top);
    vi.mocked(el.getBoundingClientRect).mockImplementation(
      () => ({ top: top - scroller.scrollTop }) as DOMRect,
    );
    nav.smoothScrollTo(el, 0, 'target');
    vi.advanceTimersByTime(160);
    top = 2200;
    vi.advanceTimersByTime(1000);
    expect(scroller.scrollTop).toBe(2200);
    manager.destroy();
  });

  it('uses the mounted row rather than a stale mirror estimate', () => {
    const { manager, nav, scroller, target } = harness();
    const main = document.createElement('main');
    document.body.appendChild(main);
    main.appendChild(scroller);
    const anchor = target(1000);
    anchor.setAttribute('data-gv-thread-anchor', 'turn');
    target(1700).setAttribute('data-turn-key', 'turn');
    nav.smoothScrollTo(anchor, 0, 'u-turn');
    vi.advanceTimersByTime(700);
    expect(scroller.scrollTop).toBe(1700);
    manager.destroy();
  });

  it('keeps the prompt below the native header on both the jump and the mounted correction', () => {
    const { manager, nav, scroller, target } = harness();
    const main = document.createElement('main');
    document.body.appendChild(main);
    main.appendChild(scroller);
    scroller.style.scrollPaddingTop = '80px';
    const anchor = target(1000);
    anchor.setAttribute('data-gv-thread-anchor', 'turn');
    nav.smoothScrollTo(anchor, 0, 'u-turn');
    expect(scroller.scrollTop).toBe(920);
    const row = target(1200);
    row.setAttribute('data-turn-key', 'turn');
    vi.advanceTimersByTime(700);
    expect(row.getBoundingClientRect().top).toBe(80);
    manager.destroy();
  });

  it('keeps a clicked short last turn active at the scroll limit until manual input', () => {
    const { manager, nav, scroller, target } = harness();
    nav.ui.timelineBar = document.createElement('div');
    document.body.appendChild(nav.ui.timelineBar);
    nav.setupEventListeners();
    const first = { id: 'first', element: target(9000) };
    const last = { id: 'last', element: target(9800) };
    nav.markers = [first, last];
    nav.markerMap = new Map(nav.markers.map((m) => [m.id, m]));
    nav.smoothScrollTo(last.element, 0, last.id);
    vi.advanceTimersByTime(700);
    expect(scroller.scrollTop).toBe(9400);
    nav.computeActiveByScroll();
    expect(nav.activeTurnId).toBe(last.id);
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
    scroller.scrollTop = 9300;
    nav.computeActiveByScroll();
    expect(nav.activeTurnId).toBe(first.id);
    manager.destroy();
  });

  it('keeps negative scroll coordinates on column-reverse layouts', () => {
    const { manager, nav, scroller, target } = harness();
    scroller.style.flexDirection = 'column-reverse';
    nav.smoothScrollTo(target(-3500), 0, 'reverse');
    vi.advanceTimersByTime(700);
    expect(scroller.scrollTop).toBe(-3500);
    manager.destroy();
  });

  it('stops delayed corrections when the user scrolls manually', () => {
    const { manager, nav, scroller, target } = harness();
    nav.ui.timelineBar = document.createElement('div');
    document.body.appendChild(nav.ui.timelineBar);
    nav.setupEventListeners();
    nav.smoothScrollTo(target(5000), 600, 'old');
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    scroller.scrollTop = 900;
    vi.advanceTimersByTime(2000);
    expect(scroller.scrollTop).toBe(900);
    manager.destroy();
  });

  it('follows a late native layout commit, but releases the anchor after user input', () => {
    const { manager, nav, scroller, target } = harness();
    nav.ui.timelineBar = document.createElement('div');
    document.body.appendChild(nav.ui.timelineBar);
    nav.setupEventListeners();
    let top = 1000;
    const el = target(top);
    vi.mocked(el.getBoundingClientRect).mockImplementation(
      () => ({ top: top - scroller.scrollTop }) as DOMRect,
    );
    nav.smoothScrollTo(el, 0, 'target');
    vi.advanceTimersByTime(3000);
    top = 2200;
    nav.refreshForThreadChange();
    vi.advanceTimersByTime(700);
    expect(scroller.scrollTop).toBe(2200);
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    scroller.scrollTop = 2300;
    top = 2500;
    nav.refreshForThreadChange();
    vi.advanceTimersByTime(700);
    expect(scroller.scrollTop).toBe(2300);
    manager.destroy();
  });

  it('discards a pending favorite when the reader wheels over a body-level overlay', () => {
    const { manager, nav, scroller, target } = harness();
    nav.ui.timelineBar = document.createElement('div');
    nav.setupEventListeners();
    history.replaceState({ route: 7 }, '', '/?x=1#gv-turn-old');
    nav.handleStarredMessageNavigation();
    vi.advanceTimersByTime(450); // Target is still in an unloaded page.
    document.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 60 }));
    nav.markerMap.set('old', { id: 'old', element: target(500) });
    scroller.scrollTop = 8000;
    vi.advanceTimersByTime(6000);
    expect(scroller.scrollTop).toBe(8000);
    expect(location.hash).toBe('');
    expect(location.search).toBe('?x=1');
    expect(history.state).toEqual({ route: 7 });
    manager.destroy();
  });

  it('opens only the latest favorite when it mounts and preserves the router state', () => {
    const { manager, nav, scroller, target } = harness();
    history.replaceState({ route: 7 }, '', '/#gv-turn-old');
    nav.handleStarredMessageNavigation();
    history.replaceState({ route: 8 }, '', '/#gv-turn-new');
    nav.handleStarredMessageNavigation();
    vi.advanceTimersByTime(400);
    nav.markerMap.set('new', { id: 'new', element: target(700) });
    vi.advanceTimersByTime(5000);
    expect(scroller.scrollTop).toBe(700);
    expect(location.hash).toBe('');
    expect(history.state).toEqual({ route: 8 });
    manager.destroy();
  });

  it('honors a wheel event before initialization handles the entry fragment', () => {
    const { manager, nav, scroller, target } = harness();
    nav.ui.timelineBar = document.createElement('div');
    nav.setupEventListeners();
    history.replaceState(null, '', '/#gv-turn-old');
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 70 }));
    scroller.scrollTop = 7500;
    nav.markerMap.set('old', { id: 'old', element: target(500) });
    nav.handleStarredMessageNavigation();
    vi.advanceTimersByTime(3000);
    expect(scroller.scrollTop).toBe(7500);
    manager.destroy();
  });
});
