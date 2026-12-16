/** @module @theme/modules */

import { BaseComponent, defineComponent } from '@theme/component';
import { prefersReducedMotion, isRTL, debounce, themeString, announce } from '@theme/utilities';

/**
 * @param {Element} element
 * @returns {AccordionElement|null}
 */
function nearestAccordion(element) {
  let node = element.parentElement;

  while (node) {
    if (node instanceof AccordionElement) return node;
    node = node.parentElement;
  }

  return null;
}

export class AccordionElement extends BaseComponent {
  /** @type {WeakMap<HTMLDetailsElement, {animation: Animation, fade: Animation|null, direction: 'open'|'close'}>} */
  #animations = new WeakMap();

  /** @type {MediaQueryList|null} */
  #query = null;

  setup() {
    for (const item of this.#items()) {
      const summary = item.querySelector('summary');
      if (!summary) continue;

      this.on(summary, 'click', (event) => this.#onSummaryClick(event, item));
    }

    this.#watchBreakpoint();
  }

  /** @param {CustomEvent} event */
  blockSelected(event) {
    const target = /** @type {Node} */ (event.target);
    const item = this.#items().find((details) => details === target || details.contains(target));
    if (item && !item.open) this.open(item);
  }

  teardown() {
    this.#query = null;
  }

  /** @param {HTMLDetailsElement} item */
  open(item) {
    const direction = this.#animations.get(item)?.direction;
    if (direction === 'open' || (item.open && direction !== 'close')) return;

    if (this.#single) {
      for (const other of this.#items()) {
        if (other !== item && other.open) this.close(other);
      }
    }

    item.open = true;
    this.#animateOpen(item);
  }

  /** @param {HTMLDetailsElement} item */
  close(item) {
    if (!item.open || this.#animations.get(item)?.direction === 'close') return;
    this.#animateClose(item);
  }

  openAll() {
    for (const item of this.#items()) item.open = true;
  }

  /** @returns {number|null} The width below which this group collapses. */
  get collapseBelow() {
    const value = Number(this.dataset.collapseBelow);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  get #single() {
    return this.dataset.single !== undefined && this.dataset.single !== 'false';
  }

  #watchBreakpoint() {
    const width = this.collapseBelow;
    if (width === null) return;

    this.#query = window.matchMedia(`(min-width: ${width}px)`);

    const apply = () => {
      const expanded = this.#query.matches;
      this.toggleAttribute('data-static', expanded);

      for (const item of this.#items()) {
        const summary = item.querySelector('summary');

        if (expanded) {
          item.open = true;
          summary?.setAttribute('data-static', '');
          if (summary) summary.inert = true;
        } else {
          item.open = item.hasAttribute('data-default-open');
          summary?.removeAttribute('data-static');
          if (summary) summary.inert = false;
        }
      }
    };

    this.on(this.#query, 'change', apply);
    apply();
  }

  /** @returns {HTMLDetailsElement[]} */
  #items() {
    return [...this.querySelectorAll('details:not([data-no-collapse])')].filter((item) => nearestAccordion(item) === this);
  }

  /**
   * @param {HTMLDetailsElement} item
   * @returns {HTMLElement|null}
   */
  #panelOf(item) {
    return item.querySelector(':scope > *:not(summary)');
  }

  /**
   * @param {MouseEvent} event
   * @param {HTMLDetailsElement} item
   */
  #onSummaryClick(event, item) {
    if (this.hasAttribute('data-static')) {
      event.preventDefault();
      return;
    }

    if (prefersReducedMotion()) {
      if (!item.open && this.#single) {
        for (const other of this.#items()) {
          if (other !== item) other.open = false;
        }
      }
      return;
    }

    event.preventDefault();
    item.open ? this.close(item) : this.open(item);
  }

  /** @param {HTMLDetailsElement} item */
  #animateOpen(item) {
    const panel = this.#panelOf(item);
    if (!panel || prefersReducedMotion()) return;

    const start = this.#stop(item) ?? this.#closedHeight(item);
    const { duration, easing } = this.#timing('open');
    this.#run(item, 'open', start, item.offsetHeight, panel, duration, easing);
  }

  /** @param {HTMLDetailsElement} item */
  #animateClose(item) {
    const panel = this.#panelOf(item);

    if (!panel || prefersReducedMotion()) {
      item.open = false;
      return;
    }

    const start = this.#stop(item) ?? item.offsetHeight;
    const { duration, easing } = this.#timing('close');
    this.#run(item, 'close', start, this.#closedHeight(item), panel, duration, easing);
  }

  /**
   * An accordion may set its own pace with data-open-duration, data-close-duration (ms)
   * and data-easing; without them it keeps the theme's default timing.
   * @param {'open'|'close'} direction
   * @returns {{duration: number, easing: string}}
   */
  #timing(direction) {
    const opening = direction === 'open';
    const duration = Number(opening ? this.dataset.openDuration : this.dataset.closeDuration);

    return {
      duration: Number.isFinite(duration) && duration > 0 ? duration : opening ? 300 : 260,
      easing: this.dataset.easing || (opening ? 'cubic-bezier(0.16, 1, 0.3, 1)' : 'cubic-bezier(0.33, 0, 0.2, 1)'),
    };
  }

  /**
   * @param {HTMLDetailsElement} item
   * @returns {number|null} The height it had reached, or null when idle.
   */
  #stop(item) {
    const running = this.#animations.get(item);
    if (!running) return null;

    const height = item.getBoundingClientRect().height;
    running.animation.cancel();
    running.fade?.cancel();
    return height;
  }

  /**
   * @param {HTMLDetailsElement} item
   * @returns {number}
   */
  #closedHeight(item) {
    const panel = this.#panelOf(item);
    if (!panel) return item.offsetHeight;

    const previous = panel.style.display;
    panel.style.display = 'none';
    const height = item.offsetHeight;

    if (previous) panel.style.display = previous;
    else panel.style.removeProperty('display');

    return height;
  }

  /**
   * @param {HTMLDetailsElement} item
   * @param {'open'|'close'} direction
   * @param {number} start
   * @param {number} end
   * @param {HTMLElement} panel
   * @param {number} duration
   * @param {string} easing
   */
  #run(item, direction, start, end, panel, duration, easing) {
    this.#clip(item, true);

    const animation = item.animate([{ height: `${start}px` }, { height: `${end}px` }], {
      duration,
      easing,
      fill: 'both',
    });

    const fade = panel.animate(
      direction === 'open' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }],
      { duration: Math.round(duration * 0.7), easing: 'ease-out', fill: 'both' }
    );

    this.#animations.set(item, { animation, fade, direction });
    // [open] only drops once a close finishes, so this lets an icon turn as the close starts.
    item.toggleAttribute('data-closing', direction === 'close');

    animation.finished
      .then(() => {
        if (this.#animations.get(item)?.animation !== animation) return;
        this.#animations.delete(item);

        if (direction === 'close') item.open = false;
        item.removeAttribute('data-closing');

        animation.cancel();
        fade.cancel();
        item.style.removeProperty('height');
        this.#clip(item, false);
      })
      .catch(() => {});
  }

  /**
   * @param {HTMLDetailsElement} item
   * @param {boolean} on
   */
  #clip(item, on) {
    if (on) {
      item.dataset.accordionClipped ??= item.style.overflow;
      item.style.overflow = 'hidden';
      return;
    }

    const previous = item.dataset.accordionClipped;
    if (previous === undefined) return;

    item.style.overflow = previous;
    delete item.dataset.accordionClipped;
  }
}

defineComponent('accordion-element', AccordionElement);

const FOOTER_MAX_COLUMNS = 6;

export class FooterColumns extends AccordionElement {
  /** @type {MutationObserver|null} */
  #watcher = null;

  /** @type {ResizeObserver|null} */
  #resizer = null;

  /** @type {number} */
  #pending = 0;

  /** @type {number} Re-measure passes since the last settled layout. */
  #passes = 0;

  setup() {
    super.setup();

    this.#watcher = new MutationObserver(() => this.#schedule(true));
    this.#watcher.observe(this, {
      childList: true,
      subtree: false,
      attributes: true,
      attributeFilter: ['style', 'data-divider'],
    });

    if (typeof ResizeObserver === 'function') {
      this.#resizer = new ResizeObserver(() => {
        this.#passes = 0;
        this.#measure();
      });
      this.#resizer.observe(this);
    } else {
      this.#measure();
    }
  }

  #schedule(reset = false) {
    if (reset) this.#passes = 0;
    if (this.#pending) return;

    this.#pending = requestAnimationFrame(() => {
      this.#pending = 0;
      this.#measure();
    });
  }

  teardown() {
    super.teardown();
    this.#watcher?.disconnect();
    this.#watcher = null;
    this.#resizer?.disconnect();
    this.#resizer = null;
    if (this.#pending) cancelAnimationFrame(this.#pending);
    this.#pending = 0;
  }

  #measure() {
    const children = Array.from(this.children);
    const columns = children.filter((el) => el.classList.contains('footer-column'));
    const policy = children.find((el) => el.classList.contains('footer__policies'));

    if (columns.length === 0) return this.removeAttribute('data-measured');

    const tracks = columns
      .slice(0, FOOTER_MAX_COLUMNS)
      .map((el) => {
        const share = parseFloat(getComputedStyle(el).getPropertyValue('--column-width'));
        return `${Number.isFinite(share) && share > 0 ? (share / 100).toFixed(4) : 1}fr`;
      })
      .join(' ');

    const asideIndex = columns.findIndex((el) => el.hasAttribute('data-divider'));
    const hasAside = asideIndex >= 0;

    const trackCount = Math.min(columns.length, FOOTER_MAX_COLUMNS);
    const span = Math.min(Math.max(hasAside ? asideIndex : trackCount, 1), trackCount);

    this.style.setProperty('--panel-tracks', tracks);
    this.style.setProperty('--policy-span', String(span));

    const pinAside = hasAside && asideIndex < trackCount;

    if (pinAside) this.style.setProperty('--aside-column', String(asideIndex + 1));
    else this.style.removeProperty('--aside-column');

    this.toggleAttribute('data-aside-pinned', pinAside);

    const others = children.filter(
      (el) =>
        el !== policy &&
        !el.classList.contains('footer-column') &&
        !el.classList.contains('footer-utilities') &&
        !el.classList.contains('footer-legal')
    );
    const columnRows = new Set(columns.map((el) => Math.round(el.getBoundingClientRect().top))).size;
    const spansPolicy =
      Boolean(policy) && columnRows === 1 && others.length === 0 && columns.length <= trackCount;

    this.style.setProperty('--aside-span', spansPolicy ? '2' : '1');

    this.toggleAttribute('data-measured', true);

    const rows = this.#rowCount();
    const value = 'auto '.repeat(rows).trim();

    if (this.style.getPropertyValue('--panel-card-rows') === value) return;

    this.style.setProperty('--panel-card-rows', value);

    if (this.#passes < 4) {
      this.#passes += 1;
      this.#schedule();
    }
  }

  /** @returns {number} */
  #rowCount() {
    const inside = [...this.children].filter(
      (el) => !el.classList.contains('footer-utilities') && !el.classList.contains('footer-legal')
    );
    return Math.max(new Set(inside.map((el) => Math.round(el.getBoundingClientRect().top))).size, 1);
  }
}

defineComponent('footer-columns', FooterColumns);

export class TabsElement extends BaseComponent {
  setup() {
    const tabs = this.#tabs();
    if (tabs.length === 0) return;

    const initial = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    this.select(initial >= 0 ? initial : 0, { focus: false });

    for (const [index, tab] of tabs.entries()) {
      this.on(tab, 'click', (event) => {
        event.preventDefault();
        this.select(index);
      });
      this.on(tab, 'keydown', (event) => this.#onKeydown(event, index));
    }
  }

  /**
   * @param {number} index
   * @param {{ focus?: boolean }} [options]
   */
  select(index, { focus = true } = {}) {
    const tabs = this.#tabs();
    const panels = this.#panels();
    if (index < 0 || index >= tabs.length) return;

    for (const [i, tab] of tabs.entries()) {
      const selected = i === index;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = 0;
      panels[i]?.toggleAttribute('hidden', !selected);
    }

    if (focus) tabs[index].focus();
    this.dataset.selected = String(index);
  }

  /** @returns {number} */
  get selectedIndex() {
    return Number(this.dataset.selected) || 0;
  }

  /** @returns {HTMLElement[]} */
  #tabs() {
    const list = this.querySelector('[role="tablist"]') ?? this;
    return /** @type {HTMLElement[]} */ ([...list.querySelectorAll('[role="tab"]')]);
  }

  /** @returns {HTMLElement[]} */
  #panels() {
    return /** @type {HTMLElement[]} */ ([...this.querySelectorAll('[role="tabpanel"]')]);
  }

  /**
   * @param {KeyboardEvent} event
   * @param {number} index
   */
  #onKeydown(event, index) {
    const tabs = this.#tabs();
    const forward = isRTL() ? 'ArrowLeft' : 'ArrowRight';
    const backward = isRTL() ? 'ArrowRight' : 'ArrowLeft';

    let next = null;

    switch (event.key) {
      case forward:
      case 'ArrowDown':
        next = (index + 1) % tabs.length;
        break;
      case backward:
      case 'ArrowUp':
        next = (index - 1 + tabs.length) % tabs.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = tabs.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    this.select(next);
  }
}

defineComponent('tabs-element', TabsElement);

export class ShowMore extends BaseComponent {
  static requiredRefs = ['content', 'button'];

  /** @type {ResizeObserver|null} */
  #observer = null;

  setup() {
    this.on(this.refs.button, 'click', () => this.toggle());

    this.#observer = new ResizeObserver(() => this.#measure());
    this.#observer.observe(this.refs.content);
  }

  teardown() {
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /** @returns {boolean} */
  get expanded() {
    return this.refs.button.getAttribute('aria-expanded') === 'true';
  }

  toggle() {
    this.#setExpanded(!this.expanded);
  }

  expand() {
    this.#setExpanded(true);
  }

  collapse() {
    this.#setExpanded(false);
  }

  /** @param {boolean} expanded */
  #setExpanded(expanded) {
    const { content, button } = this.refs;

    button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    this.toggleAttribute('data-expanded', expanded);

    content.style.maxHeight = expanded ? `${content.scrollHeight}px` : `${this.#threshold()}px`;

    const label = expanded ? button.dataset.labelLess : button.dataset.labelMore;
    if (label) (button.querySelector('[data-ref="label"]') || button).textContent = label;

    if (expanded) {
      content.addEventListener(
        'transitionend',
        () => {
          if (this.expanded) content.style.maxHeight = 'none';
        },
        { once: true }
      );
    }
  }

  /** @returns {number} */
  #threshold() {
    return Number(this.dataset.height) || 180;
  }

  #measure() {
    const { content, button } = this.refs;
    const threshold = this.#threshold();

    const previous = content.style.maxHeight;
    content.style.maxHeight = 'none';
    const natural = content.scrollHeight;
    content.style.maxHeight = previous;

    const needed = natural > threshold + 16;

    button.toggleAttribute('hidden', !needed);
    this.toggleAttribute('data-collapsible', needed);

    if (!needed) content.style.maxHeight = 'none';
    else if (!this.expanded) content.style.maxHeight = `${threshold}px`;
  }
}

defineComponent('show-more', ShowMore);

export class ScrollStrip extends BaseComponent {
  static requiredRefs = ['list'];

  /** @type {ResizeObserver|null} */
  #observer = null;

  #overflowing = false;

  #dragging = false;

  #swallowClick = false;

  #sync = () => {
    const list = this.refs.list;
    if (!list || !this.isConnected) return;
    const overflowing = list.scrollWidth - list.clientWidth > 1;
    if (overflowing === this.#overflowing) return;
    this.#overflowing = overflowing;
    list.toggleAttribute('data-lenis-prevent-wheel', overflowing);
    list.toggleAttribute('data-draggable', overflowing);
  };

  setup() {
    const list = this.refs.list;

    this.#observer = new ResizeObserver(() => {
      this.#sync();
    });
    this.#observer.observe(list);

    this.on(list, 'wheel', (event) => this.#onWheel(/** @type {WheelEvent} */ (event)), { passive: false });
    this.on(list, 'pointerdown', (event) => this.#onPointerDown(/** @type {PointerEvent} */ (event)));
    this.on(list, 'dragstart', (event) => {
      if (this.#overflowing) event.preventDefault();
    });
    this.on(list, 'click', (event) => {
      if (!this.#swallowClick) return;
      this.#swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, { capture: true });
  }

  teardown() {
    this.#observer?.disconnect();
    this.#observer = null;
    this.#dragging = false;
    this.#swallowClick = false;
    this.refs.list?.removeAttribute('data-dragging');
  }

  /** @param {PointerEvent} event */
  #onPointerDown(event) {
    this.#swallowClick = false;
    const list = this.refs.list;
    if (!list || !this.#overflowing || event.pointerType === 'touch' || event.button !== 0) return;

    const startX = event.clientX;
    const startScroll = list.scrollLeft;

    /** @param {PointerEvent} move */
    const onMove = (move) => {
      const delta = move.clientX - startX;
      if (!this.#dragging) {
        if (Math.abs(delta) < 5) return;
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
    const next = list.scrollLeft + (isRTL() ? -event.deltaY : event.deltaY);
    if (isRTL() ? next > 0 || next < -max : next < 0 || next > max) return;

    event.preventDefault();
    list.scrollBy({ left: isRTL() ? -event.deltaY : event.deltaY, behavior: 'instant' });
  }
}

defineComponent('scroll-strip', ScrollStrip);

export class FitText extends BaseComponent {
  static requiredRefs = ['text'];

  /** @type {ResizeObserver|null} */
  #observer = null;

  #width = 0;

  setup() {
    this.#observer = new ResizeObserver(() => this.#fit());
    this.#observer.observe(this);

    document.fonts?.ready.then(() => this.#fit(true));
  }

  teardown() {
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /** @param {boolean} [force] - Refit even when the width has not changed */
  #fit(force = false) {
    const available = this.clientWidth;
    if (!available || (!force && available === this.#width)) return;
    this.#width = available;

    const text = this.refs.text;
    const size = parseFloat(getComputedStyle(text).fontSize);
    const natural = text.getBoundingClientRect().width;
    if (!size || !natural) return;

    this.style.setProperty('--fit-size', `${((size * available) / natural).toFixed(2)}px`);
    this.setAttribute('data-fitted', '');
  }
}

defineComponent('fit-text', FitText);

export class DeferredMedia extends BaseComponent {
  static requiredRefs = ['template'];

  /** @type {boolean} */
  #loaded = false;

  /** @type {(() => void)|null} */
  #cancelObserve = null;

  setup() {
    this.#loaded = this.hasAttribute('data-loaded');

    if (this.refs.poster) {
      this.on(this.refs.poster, 'click', (event) => {
        event.preventDefault();
        this.load();
      });
    }

    if (this.dataset.autoplay === 'true') this.#loadWhenVisible();
  }

  teardown() {
    this.#cancelObserve?.();
    this.#cancelObserve = null;
  }

  /** @returns {HTMLElement|null} The inserted media element. */
  load() {
    if (this.#loaded) return this.querySelector('video, iframe, model-viewer');

    const template = this.refs.template;
    if (!(template instanceof HTMLTemplateElement)) return null;

    const host = this.refs.container instanceof HTMLElement ? this.refs.container : this;
    host.appendChild(template.content.cloneNode(true));

    this.#loaded = true;
    this.setAttribute('data-loaded', '');
    this.refs.poster?.setAttribute('hidden', '');

    const media = this.querySelector('video, iframe, model-viewer');

    if (media instanceof HTMLVideoElement) media.play().catch(() => {});

    if (media instanceof HTMLElement && this.dataset.autoplay !== 'true') {
      media.setAttribute('tabindex', '-1');
      media.focus({ preventScroll: true });
    }

    return media instanceof HTMLElement ? media : null;
  }

  /** @returns {boolean} */
  get loaded() {
    return this.#loaded;
  }

  #loadWhenVisible() {
    if (!('IntersectionObserver' in window)) {
      this.load();
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        this.load();
      },
      { rootMargin: '200px' }
    );

    observer.observe(this);
    this.#cancelObserve = () => observer.disconnect();
  }
}

defineComponent('deferred-media', DeferredMedia);

export class ShareButton extends BaseComponent {
  static requiredRefs = ['button'];

  /** @type {number|null} */
  #timer = null;

  setup() {
    this.on(this.refs.button, 'click', this.#onClick);
  }

  teardown() {
    if (this.#timer !== null) window.clearTimeout(this.#timer);
    this.#timer = null;
  }

  /** @returns {string} */
  get url() {
    return this.dataset.url || window.location.href;
  }

  /** @returns {string} */
  get title() {
    return this.dataset.title || document.title;
  }

  /** @param {MouseEvent} event */
  #onClick = async (event) => {
    event.preventDefault();

    if (navigator.share) {
      try {
        await navigator.share({ title: this.title, url: this.url });
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
      }
    }

    await this.copy();
  };

  /** @returns {Promise<boolean>} */
  async copy() {
    try {
      await navigator.clipboard.writeText(this.url);
      this.#confirm(themeString('shareCopied', ''));
      return true;
    } catch {
      this.#selectFallback();
      return false;
    }
  }

  /** @param {string} message */
  #confirm(message) {
    announce(message);

    const { feedback } = this.refs;
    if (!(feedback instanceof HTMLElement)) return;

    feedback.textContent = message;
    feedback.hidden = false;

    if (this.#timer !== null) window.clearTimeout(this.#timer);
    this.#timer = window.setTimeout(() => {
      feedback.hidden = true;
    }, 3000);
  }

  #selectFallback() {
    const { feedback } = this.refs;
    if (!(feedback instanceof HTMLElement)) {
      announce(this.url);
      return;
    }

    const input = Object.assign(document.createElement('input'), {
      type: 'text',
      readOnly: true,
      value: this.url,
      className: 'share-button__url'
    });
    input.setAttribute('aria-label', themeString('shareLink', ''));

    feedback.replaceChildren(input);
    feedback.hidden = false;

    input.select();
    announce(themeString('shareCopyManually', ''));
  }
}

defineComponent('share-button', ShareButton);

export class CustomSelect extends BaseComponent {
  static requiredRefs = ['details', 'trigger', 'value'];

  setup() {
    const { details } = this.refs;

    this.on(this, 'change', () => this.sync());
    this.on(details, 'toggle', this.#onToggle);
    this.on(this, 'keydown', this.#onKeydown);
    this.on(this, 'focusout', this.#onFocusOut);

    this.delegate('click', '.custom-select__option', () => this.#closeAfterPick());

    this.on(document, 'pointerdown', (event) => {
      if (details.open && event.target instanceof Node && !this.contains(event.target)) this.close();
    });
  }

  /** @returns {HTMLInputElement|null} */
  get checkedInput() {
    const input = this.querySelector('input[type="radio"]:checked');
    return input instanceof HTMLInputElement ? input : null;
  }

  /** @returns {string} The chosen value, or '' when none is checked. */
  get value() {
    return this.checkedInput?.value ?? '';
  }

  /**
   * @param {string} value
   * @returns {boolean} True when the value exists.
   */
  select(value) {
    const input = this.querySelector(`input[type="radio"][value="${CSS.escape(value)}"]`);
    if (!(input instanceof HTMLInputElement)) return false;

    if (!input.checked) {
      input.checked = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  }

  sync() {
    const input = this.checkedInput;
    if (!input) return;

    const text = input.labels?.[0]?.querySelector('.custom-select__label')?.textContent;
    this.refs.value.textContent = text?.trim() || input.value;
  }

  /** @param {Object} [options] @param {boolean} [options.focus=false] Return focus to the trigger. */
  close({ focus = false } = {}) {
    this.refs.details.open = false;
    if (focus) this.refs.trigger.focus({ preventScroll: true });
  }

  #onToggle = () => {
    if (!this.refs.details.open) return;
    (this.checkedInput || this.querySelector('input[type="radio"]'))?.focus({ preventScroll: true });
  };

  #closeAfterPick() {
    requestAnimationFrame(() => this.close({ focus: true }));
  }

  /** @param {KeyboardEvent} event */
  #onKeydown = (event) => {
    if (!this.refs.details.open) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      this.close({ focus: true });
      return;
    }

    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== 'radio') return;

    if (event.key === 'Enter') {
      event.preventDefault();
      this.select(input.value);
      this.close({ focus: true });
    } else if (event.key === ' ') {
      this.#closeAfterPick();
    }
  };

  /** @param {FocusEvent} event */
  #onFocusOut = (event) => {
    if (!this.refs.details.open) return;
    if (!(event.relatedTarget instanceof Node) || this.contains(event.relatedTarget)) return;

    this.close();
  };
}

defineComponent('custom-select', CustomSelect);

export default { AccordionElement, TabsElement, ShowMore, DeferredMedia, ShareButton, CustomSelect };
