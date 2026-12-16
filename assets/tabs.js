/** @module @theme/tabs */
import { BaseComponent, defineComponent } from '@theme/component';
import { prefersReducedMotion, isDesignMode, isRTL } from '@theme/utilities';
import { animate, getPreset, motionEnabled, EASING } from '@theme/motion-engine';

const DRAG_THRESHOLD = 5;

export class TabGroup extends BaseComponent {
  static requiredRefs = ['list'];

  /** @type {ResizeObserver|null} */
  #observer = null;

  /** @type {number} */
  #index = 0;

  /** @type {number|null} */
  #instantFrame = null;

  /** @type {boolean} Whether the strip currently has more tabs than it can show. */
  #overflowing = false;

  /** @type {boolean} Whether a pointer drag is currently moving the strip. */
  #dragging = false;

  /** @type {boolean} Whether the next `click` is the tail of a drag. */
  #swallowClick = false;

  setup() {
    const initial = this.tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    this.#index = initial === -1 ? 0 : initial;

    this.delegate('click', '[role="tab"]', (event, tab) => {
      event.preventDefault();

      if (this.#swallowClick) {
        this.#swallowClick = false;
        if (/** @type {MouseEvent} */ (event).detail > 0) return;
      }

      this.select(this.tabs.indexOf(tab));
    });

    this.on(this.refs.list, 'keydown', (event) => this.#onKeydown(event));

    if (this.dataset.hover === 'true') {
      this.delegate('pointerenter', '[role="tab"]', (_event, tab) => {
        if (this.#dragging) return;
        this.select(this.tabs.indexOf(tab));
      }, { capture: true });
    }

    this.#observer = new ResizeObserver(() => {
      this.#syncOverflow();
      this.#placeMarker(false);
    });
    this.#observer.observe(this.refs.list);

    this.on(this.refs.list, 'wheel', (event) => this.#onWheel(event), { passive: false });

    this.on(this.refs.list, 'pointerdown', (event) => this.#onPointerDown(event));

    this.on(this.refs.list, 'dragstart', (event) => {
      if (this.#overflowing) event.preventDefault();
    });

    document.fonts?.ready.then(() => {
      if (!this.isConnected) return;
      this.#placeMarker(false);
      this.#syncOverflow();
    });

    if (isDesignMode()) {
      this.on(document, 'shopify:block:select', (event) => {
        const target = /** @type {HTMLElement} */ (event.target);
        if (!(target instanceof HTMLElement)) return;

        const panels = this.panels;
        const index = panels.findIndex((panel) => panel === target || panel.contains(target));
        if (index !== -1) this.select(index);
      });
    }

    this.select(this.#index, { silent: true, animate: false });
  }

  teardown() {
    this.#observer?.disconnect();
    this.#observer = null;
    if (this.#instantFrame !== null) cancelAnimationFrame(this.#instantFrame);
    this.#instantFrame = null;

    this.#dragging = false;
    this.#swallowClick = false;
    this.refs.list?.removeAttribute('data-dragging');
  }

  /** @returns {HTMLElement[]} */
  get tabs() {
    return /** @type {HTMLElement[]} */ ([...this.refs.list.querySelectorAll('[role="tab"]')]);
  }

  /** @returns {HTMLElement[]} */
  get panels() {
    return /** @type {HTMLElement[]} */ ([...this.querySelectorAll('[role="tabpanel"]')]).filter(
      (panel) => panel.closest('tab-group') === this
    );
  }

  /** @returns {number} */
  get selectedIndex() {
    return this.#index;
  }

  /**
   * @param {number} index
   * @param {{ silent?: boolean, animate?: boolean }} [options]
   */
  select(index, options = {}) {
    const tabs = this.tabs;
    if (index < 0 || index >= tabs.length) return;

    const changed = index !== this.#index;
    this.#index = index;

    tabs.forEach((tab, position) => {
      const isSelected = position === index;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = 0;
    });

    this.panels.forEach((panel, position) => {
      panel.toggleAttribute('hidden', position !== index);
    });

    if (changed && options.animate !== false && !options.silent) this.#playPanel(this.panels[index]);

    this.#placeMarker(options.animate !== false);

    if (!options.silent) this.#revealTab(tabs[index], options.animate !== false);

    if (!options.silent) {
      this.dispatchEvent(
        new CustomEvent('tab-group:select', { bubbles: true, detail: { index } })
      );
    }
  }

  #syncOverflow() {
    const list = this.refs.list;
    if (!list) return;

    const overflowing = list.scrollWidth - list.clientWidth > 1;
    if (overflowing === this.#overflowing) return;

    this.#overflowing = overflowing;
    list.toggleAttribute('data-lenis-prevent-wheel', overflowing);
    list.toggleAttribute('data-draggable', overflowing);
  }

  /** @param {PointerEvent} event */
  #onPointerDown(event) {
    this.#swallowClick = false;

    const list = this.refs.list;
    if (!list || !this.#overflowing) return;

    if (event.pointerType === 'touch') return;

    if (event.button !== 0) return;

    const startX = event.clientX;
    const startScroll = list.scrollLeft;

    /** @param {PointerEvent} move */
    const onMove = (move) => {
      const delta = move.clientX - startX;

      if (!this.#dragging) {
        if (Math.abs(delta) < DRAG_THRESHOLD) return;

        this.#dragging = true;
        list.toggleAttribute('data-dragging', true);
      }

      list.scrollLeft = startScroll - delta;
    };

    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);

      if (!this.#dragging) return;

      this.#dragging = false;
      list.removeAttribute('data-dragging');

      this.#swallowClick = true;
    };

    document.addEventListener('pointermove', onMove, { signal: this.signal });
    document.addEventListener('pointerup', onUp, { signal: this.signal });
    document.addEventListener('pointercancel', onUp, { signal: this.signal });
  }

  /** @param {WheelEvent} event */
  #onWheel(event) {
    const list = this.refs.list;
    if (!list || !this.#overflowing) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

    const max = list.scrollWidth - list.clientWidth;
    const next = list.scrollLeft + event.deltaY;
    if (next < 0 || next > max) return;

    event.preventDefault();

    list.scrollBy({ left: event.deltaY, behavior: 'instant' });
  }

  /**
   * @param {HTMLElement|undefined} tab
   * @param {boolean} animate
   */
  #revealTab(tab, animate) {
    if (!tab || !this.refs.list) return;

    const smooth = animate && !prefersReducedMotion();

    tab.scrollIntoView({
      behavior: smooth ? 'smooth' : 'auto',
      block: 'nearest',
      inline: 'nearest',
    });
  }

  /**
   * @param {HTMLElement} tab
   * @returns {{ x: number, y: number, width: number, height: number }}
   */
  #layoutBox(tab) {
    const list = this.refs.list;
    let x = 0;
    let y = 0;
    let node = /** @type {HTMLElement|null} */ (tab);

    while (node && node !== list) {
      x += node.offsetLeft;
      y += node.offsetTop;
      const parent = /** @type {HTMLElement|null} */ (node.offsetParent);
      if (parent && parent !== list && !list.contains(parent)) {
        const listBox = list.getBoundingClientRect();
        const tabBox = tab.getBoundingClientRect();
        return {
          x: tabBox.left - listBox.left + list.scrollLeft,
          y: tabBox.top - listBox.top + list.scrollTop,
          width: tabBox.width,
          height: tabBox.height
        };
      }
      node = parent;
    }

    return { x, y, width: tab.offsetWidth, height: tab.offsetHeight };
  }

  /** @param {HTMLElement|undefined} panel */
  #playPanel(panel) {
    const preset = getPreset(this.dataset.panelMotion || '');
    if (!panel || !preset || !motionEnabled()) return;

    const items = /** @type {HTMLElement[]} */ ([...panel.querySelectorAll('[data-panel-item]')]);
    const keyframes = preset.keyframes({ distance: 64, rtl: isRTL() });

    items.forEach((item, position) => {
      item.getAnimations().forEach((running) => running.cancel());

      const animation = animate(item, keyframes, {
        duration: 700,
        delay: position * 90,
        easing: EASING.outExpo
      });

      animation?.finished.then(() => animation.cancel()).catch(() => {});
    });
  }

  /** @param {boolean} animate */
  #placeMarker(animate) {
    const marker = /** @type {HTMLElement|undefined} */ (this.refs.marker);
    const tab = this.tabs[this.#index];
    if (!marker || !tab) return;

    const box = this.#layoutBox(tab);

    if (box.width === 0 && box.height === 0) return;

    if (this.#instantFrame !== null) cancelAnimationFrame(this.#instantFrame);
    this.#instantFrame = null;
    marker.toggleAttribute('data-instant', !animate || prefersReducedMotion());

    marker.style.setProperty('--marker-width', `${box.width}px`);
    marker.style.setProperty('--marker-height', `${box.height}px`);
    marker.style.setProperty('--marker-x', `${box.x}px`);
    marker.style.setProperty('--marker-y', `${box.y}px`);
    this.setAttribute('data-marker-ready', '');

    if (!animate) {
      this.#instantFrame = requestAnimationFrame(() => {
        this.#instantFrame = requestAnimationFrame(() => {
          this.#instantFrame = null;
          marker.removeAttribute('data-instant');
        });
      });
    }
  }

  /** @param {KeyboardEvent} event */
  #onKeydown(event) {
    const vertical = this.dataset.orientation === 'vertical';
    const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
    const next = vertical ? 'ArrowDown' : 'ArrowRight';

    let target = null;

    if (event.key === previous) target = this.#index - 1;
    else if (event.key === next) target = this.#index + 1;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = this.tabs.length - 1;
    else return;

    event.preventDefault();

    const count = this.tabs.length;
    const index = ((target % count) + count) % count;

    if (this.dataset.activation === 'manual') {
      this.tabs[index]?.focus();
      return;
    }

    this.select(index);
    this.tabs[index]?.focus();
  }
}

defineComponent('tab-group', TabGroup);

export default { TabGroup };
