/** @module @theme/header */
import { BaseComponent, defineComponent } from '@theme/component';
import { EVENTS } from '@theme/events';
import {
  closeDisclosure,
  isDesignMode,
  isRTL,
  matchesQuery,
  openDisclosure,
  panelOf,
  prefersReducedMotion,
  rafThrottle
} from '@theme/utilities';
import { animate, getPreset, motionEnabled, EASING } from '@theme/motion-engine';

const HOVER_IN_DELAY = 70;

const HOVER_OUT_DELAY = 180;

/**
 * @param {Element} link
 * @returns {HTMLDetailsElement|null}
 */
function detailsOf(link) {
  const next = link.nextElementSibling;
  return next instanceof HTMLDetailsElement && next.hasAttribute('data-nav-details') ? next : null;
}

/**
 * @param {HTMLDetailsElement} details
 * @returns {HTMLElement|null}
 */
function triggerOf(details) {
  const previous = details.previousElementSibling;
  return previous instanceof HTMLElement && previous.hasAttribute('data-nav-trigger') ? previous : null;
}

export class NavMenu extends BaseComponent {
  /** @type {number|null} */
  #hoverTimer = null;

  /** @type {MutationObserver|null} */
  #bayObserver = null;

  /** @type {WeakSet<HTMLDetailsElement>} */
  #bound = new WeakSet();

  /** @type {ResizeObserver|null} */
  #fitObserver = null;

  setup() {
    this.#relocatePanels();
    this.#watchFit();

    if (isDesignMode()) {
      this.on(document, 'shopify:block:select', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const panel = target.closest('[data-mega-panel]') || target.querySelector('[data-mega-panel]');
        const details = this.items.find((item) => item.contains(target) || (panel && item.contains(panel)));
        if (details) this.open(details);
      });
      this.on(document, 'shopify:block:deselect', () => this.closeAll());
    }

    if (document.readyState === 'loading') this.on(document, 'DOMContentLoaded', () => this.#relocatePanels());

    this.#watchBay();

    this.delegate('click', '[data-nav-trigger]', (event, link) => {
      const details = detailsOf(link);
      if (!details) return;

      const opensOnHover =
        !window.matchMedia('(hover: none)').matches &&
        (details.dataset.kind === 'sub' || this.dataset.trigger !== 'click');
      if (details.dataset.state === 'open' || opensOnHover) return;

      event.preventDefault();
      this.open(details);
    });

    this.delegate('click', '[data-nav-summary]', (event, summary) => {
      const details = /** @type {HTMLDetailsElement|null} */ (summary.closest('[data-nav-details]'));
      if (!details) return;

      event.preventDefault();

      const hoverOpened =
        details.dataset.state === 'open' &&
        details.dataset.kind !== 'sub' &&
        this.dataset.trigger !== 'click' &&
        !window.matchMedia('(hover: none)').matches;

      if (hoverOpened) return;

      this.toggle(details);
    });

    for (const details of this.items) this.#bindHover(details);

    this.on(this, 'keydown', (event) => this.#onKeydown(event));

    this.on(this, 'focusout', (event) => {
      const next = /** @type {Node|null} */ (event.relatedTarget);

      if (!next) return;
      if (this.contains(next)) return;

      this.closeAll();
    });

    this.on(document, EVENTS.OVERLAY_OPEN, () => this.closeAll());

    this.on(document, 'click', (event) => {
      if (this.contains(/** @type {Node} */ (event.target))) return;
      this.closeAll();
    });
  }

  teardown() {
    this.#clearHover();
    this.#bayObserver?.disconnect();
    this.#bayObserver = null;
    this.#fitObserver?.disconnect();
    this.#fitObserver = null;
  }

  /** @param {boolean} [force] */
  fit(force = false) {
    /** @type {{ fitNav?: (menu: HTMLElement, force?: boolean) => void }} */ (window.Theme ?? {}).fitNav?.(this, force);
  }

  #watchFit() {
    if (!this.querySelector('[data-nav-more]')) return;

    /** @type {{ navFitObserver?: ResizeObserver }} */ (window.Theme ?? {}).navFitObserver?.disconnect();

    const row = this.closest('.site-header__row');
    this.#fitObserver = new ResizeObserver(() => this.fit());
    for (const element of row ? [row, ...row.children] : [this]) this.#fitObserver.observe(element);

    document.fonts?.ready.then(() => this.fit(true));
  }

  /** @returns {HTMLDetailsElement[]} */
  get items() {
    return /** @type {HTMLDetailsElement[]} */ ([...this.querySelectorAll('[data-nav-details]')]);
  }

  /** @param {HTMLDetailsElement} details */
  open(details) {
    const wasOpen = details.dataset.state === 'open';

    for (const other of this.items) {
      if (other === details || other.contains(details) || details.contains(other)) continue;
      closeDisclosure(other);
    }

    openDisclosure(details);
    if (details.dataset.kind === 'sub') this.#placeFlyout(details);
    if (!wasOpen) this.#playPanel(details);
  }

  /** @param {HTMLDetailsElement} details */
  #placeFlyout(details) {
    const panel = panelOf(details);
    if (!panel || panel.classList.contains('nav__panel--end')) return;

    const room = (details.closest('.nav__panel-inner') ?? details).getBoundingClientRect();
    const width = panel.querySelector('.nav__panel-inner')?.offsetWidth ?? panel.offsetWidth;
    const endSpace = isRTL() ? room.left : window.innerWidth - room.right;
    const startSpace = isRTL() ? window.innerWidth - room.right : room.left;
    const fitsEnd = endSpace >= width + 8;
    const fitsStart = startSpace >= width + 8;

    panel.toggleAttribute('data-flip', details.closest('[data-nav-more]') ? fitsStart || !fitsEnd : !fitsEnd);
  }

  /** @param {HTMLDetailsElement} details */
  close(details) {
    for (const nested of details.querySelectorAll('[data-nav-details]')) {
      closeDisclosure(/** @type {HTMLDetailsElement} */ (nested));
    }
    closeDisclosure(details);
  }

  /** @param {HTMLDetailsElement} details */
  toggle(details) {
    if (details.dataset.state === 'open') {
      this.close(details);
    } else {
      this.open(details);
    }
  }

  closeAll() {
    this.#clearHover();
    for (const details of this.items) closeDisclosure(details);
  }

  /** @param {HTMLDetailsElement} details */
  #bindHover(details) {
    if (this.#bound.has(details)) return;
    this.#bound.add(details);

    const target = triggerOf(details) ? details.parentElement ?? details : details;
    this.on(target, 'pointerenter', (event) => this.#onPointer(event, details, true));
    this.on(target, 'pointerleave', (event) => this.#onPointer(event, details, false));
  }

  /**
   * @param {HTMLAnchorElement} link
   * @param {HTMLElement} panel
   * @param {string} name
   * @returns {HTMLDetailsElement|null}
   */
  #promote(link, panel, name) {
    const item = link.closest('.nav__item');
    if (!item) return null;

    const details = document.createElement('details');
    details.className = 'nav__details';
    details.setAttribute('data-nav-details', '');
    details.dataset.kind = 'mega';
    details.dataset.menuItem = name;

    const summary = document.createElement('summary');
    summary.setAttribute('data-nav-summary', '');
    summary.hidden = true;
    summary.textContent = link.textContent?.trim() || name;

    link.setAttribute('data-nav-trigger', '');
    link.setAttribute('aria-expanded', 'false');

    const href = link.getAttribute('href');
    const inner = panel.querySelector('.nav__panel-inner');

    if (href && href !== '#' && inner && !inner.querySelector('.nav__panel-jump')) {
      const jump = document.createElement('a');
      jump.className = 'nav__panel-jump';
      jump.href = href;
      jump.textContent = link.textContent?.trim() || name;
      inner.prepend(jump);
    }

    details.append(summary, panel);
    link.after(details);
    item.classList.add('nav__item--parent');

    return details;
  }

  #watchBay() {
    const bay = this.closest('sticky-header')?.querySelector('[data-nav-bay]');
    if (!bay) return;

    this.#bayObserver = new MutationObserver(() => {
      this.#relocatePanels();
      if (!bay.querySelector('[data-mega-panel]')) {
        this.#bayObserver?.disconnect();
        this.#bayObserver = null;
      }
    });

    this.#bayObserver.observe(bay, { childList: true, subtree: true });
  }

  #relocatePanels() {
    const bay = this.closest('sticky-header')?.querySelector('[data-nav-bay]');
    if (!bay) return;

    for (const panel of [...bay.querySelectorAll('[data-mega-panel]')]) {
      const name = /** @type {HTMLElement} */ (panel).dataset.menuItem?.trim();
      if (!name) continue;

      const details = [...this.querySelectorAll('[data-nav-details][data-menu-item]')].find(
        (node) =>
          /** @type {HTMLElement} */ (node).dataset.menuItem?.trim().toLowerCase() ===
          name.toLowerCase()
      );
      if (details) {
        const existing = panelOf(/** @type {HTMLDetailsElement} */ (details));
        if (!existing) continue;

        existing.replaceWith(panel);
        this.#bindHover(/** @type {HTMLDetailsElement} */ (details));
        continue;
      }

      const link = [...this.querySelectorAll('.nav > .nav__item > .nav__link')].find(
        (node) => node.textContent?.trim().toLowerCase() === name.toLowerCase()
      );

      if (link instanceof HTMLAnchorElement) {
        const promoted = this.#promote(link, /** @type {HTMLElement} */ (panel), name);
        if (promoted) this.#bindHover(promoted);
        continue;
      }

      console.warn(
        `[theme] Mega menu panel "${name}" has no matching header menu item.`
      );
    }
  }

  /**
   * @param {Event} event
   * @param {HTMLDetailsElement} details
   * @param {boolean} entering
   */
  #onPointer(event, details, entering) {
    if (window.matchMedia('(hover: none)').matches) return;

    const isSub = details.dataset.kind === 'sub';
    if (!isSub && this.dataset.trigger === 'click') return;

    this.#clearHover();

    this.#hoverTimer = window.setTimeout(
      () => (entering ? this.open(details) : this.close(details)),
      entering ? HOVER_IN_DELAY : HOVER_OUT_DELAY
    );
  }

  /** @param {KeyboardEvent} event */
  #onKeydown(event) {
    const target = /** @type {Element|null} */ (event.target);

    if (event.key === 'Escape') {
      const focused = target?.closest?.('[data-nav-details][data-state="open"]');
      const open = focused || this.querySelector('[data-nav-details][data-state="open"]');
      if (!open) return;

      event.stopPropagation();
      const back = triggerOf(/** @type {HTMLDetailsElement} */ (open)) ?? open.querySelector(':scope > [data-nav-summary]');
      this.close(/** @type {HTMLDetailsElement} */ (open));
      /** @type {HTMLElement|null} */ (back)?.focus({ preventScroll: true });
      return;
    }

    const trigger = target?.closest?.('[data-nav-summary]');
    const triggerLink = /** @type {HTMLElement|null} */ (target?.closest?.('[data-nav-trigger]') ?? null);

    if (triggerLink) {
      const details = detailsOf(triggerLink);
      const isSub = details?.dataset.kind === 'sub';
      const forward = isRTL() ? 'ArrowLeft' : 'ArrowRight';
      const opens =
        event.key === 'ArrowDown' || event.key === ' ' || (isSub && event.key === forward);

      if (details && opens) {
        event.preventDefault();
        this.#clearHover();
        this.open(details);
        this.#focusFirstLink(details);
        return;
      }

      if (isSub || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    }

    if (trigger && !triggerLink && (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown')) {
      const details = /** @type {HTMLDetailsElement|null} */ (trigger.closest('[data-nav-details]'));
      if (!details) return;

      event.preventDefault();
      this.#clearHover();

      if (event.key === 'ArrowDown' || details.dataset.state !== 'open') {
        this.open(details);
        if (event.key === 'ArrowDown') this.#focusFirstLink(details);
      } else {
        this.close(details);
      }
      return;
    }

    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;

    const summary = /** @type {Element|null} */ (event.target)?.closest?.('.nav > .nav__item [data-nav-summary]');
    const link = /** @type {Element|null} */ (event.target)?.closest?.('.nav > .nav__item > .nav__link');
    if (!summary && !link) return;

    const stops = /** @type {HTMLElement[]} */ ([
      ...this.querySelectorAll(
        '.nav > .nav__item:not([hidden]) > .nav__link, .nav > .nav__item:not([hidden]) > .nav__details > .nav__link:not([hidden])'
      )
    ]);
    const current = stops.indexOf(/** @type {HTMLElement} */ (summary || link));
    if (current === -1) return;

    event.preventDefault();
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const next = stops[(current + step + stops.length) % stops.length];
    next?.focus({ preventScroll: true });
  }

  /** @param {HTMLDetailsElement} details */
  #playPanel(details) {
    const panel = panelOf(details);
    if (!panel || !motionEnabled()) return;

    const inner = panel.querySelector(':scope > .nav__panel-inner');
    if (!inner) return;

    const rise = getPreset('fade-up');
    const slide = getPreset('slide-left');
    if (!rise || !slide) return;

    const rows = /** @type {HTMLElement[]} */ ([
      ...inner.querySelectorAll(
        ':scope > .dropdown > .dropdown__item, :scope > .megamenu__grid > .megamenu__item:not(.megamenu__item--tabs), :scope > .megamenu__grid > .megamenu__item--tabs .tabs__tab'
      )
    ]);
    const cards = /** @type {HTMLElement[]} */ ([
      ...inner.querySelectorAll(':scope > .megamenu__grid > .megamenu__item--tabs .tabs__panel:not([hidden]) [data-panel-item]')
    ]);

    const play = (items, keyframes, start, step) => {
      items.forEach((item, position) => {
        item.getAnimations().forEach((running) => running.cancel());
        const animation = animate(item, keyframes, {
          duration: 650,
          delay: start + position * step,
          easing: EASING.outExpo
        });
        animation?.finished.then(() => animation.cancel()).catch(() => {});
      });
    };

    play(rows, rise.keyframes({ distance: 14 }), 120, 45);
    play(cards, slide.keyframes({ distance: 64, rtl: isRTL() }), 160, 90);
  }

  /** @param {HTMLDetailsElement} details */
  #focusFirstLink(details) {
    requestAnimationFrame(() => {
      const links = panelOf(details)?.querySelectorAll(
        'a[href], button, summary:not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])'
      );
      const link = [...(links ?? [])].find((node) => !node.closest('[hidden]'));
      /** @type {HTMLElement|undefined} */ (link)?.focus({ preventScroll: true });
    });
  }

  #clearHover() {
    if (this.#hoverTimer === null) return;
    window.clearTimeout(this.#hoverTimer);
    this.#hoverTimer = null;
  }
}

defineComponent('nav-menu', NavMenu);

export class NavDisclosure extends NavMenu {}

defineComponent('nav-disclosure', NavDisclosure);

export class MobileNav extends BaseComponent {
  /** @type {string[]} */
  #stack = [];

  /** @type {ResizeObserver|null} */
  #observer = null;

  /** Drawer scroll positions saved on the way in, restored on the way back. @type {number[]} */
  #positions = [];

  /** True while screens are sliding: the height may grow but not shrink. */
  #moving = false;

  /** @type {number} */
  #settleTimer = 0;

  setup() {
    this.#adoptMegaPanels();
    this.#setupSlide();
  }

  reset() {
    this.#stack = [];
    this.#positions = [];
    this.#settle();
    this.#applySlideState();
  }

  teardown() {
    clearTimeout(this.#settleTimer);
    this.#observer?.disconnect();
    this.#observer = null;
  }

  #adoptMegaPanels() {
    const placeholders = this.querySelectorAll('[data-mobile-mega]');
    if (placeholders.length === 0) return;

    for (const placeholder of placeholders) {
      const name = /** @type {HTMLElement} */ (placeholder).dataset.mobileMega;
      if (!name) continue;

      const source = document.querySelector(
        `[data-mega-panel][data-mobile="true"][data-menu-item="${CSS.escape(name)}"]`
      );
      if (!source) continue;

      const copy = /** @type {HTMLElement} */ (source.cloneNode(true));
      copy.removeAttribute('data-mega-panel');
      copy.removeAttribute('data-nav-panel');
      copy.classList.add('nav__panel--mobile');

      for (const node of copy.querySelectorAll('[id]')) {
        const id = node.getAttribute('id');
        node.setAttribute('id', `${id}-m`);

        for (const attribute of ['aria-controls', 'aria-labelledby']) {
          for (const referrer of copy.querySelectorAll(`[${attribute}="${CSS.escape(id)}"]`)) {
            referrer.setAttribute(attribute, `${id}-m`);
          }
        }
      }

      placeholder.replaceWith(copy);
    }
  }

  #setupSlide() {
    this.#stack = [];
    this.#applySlideState(false);

    this.#observer = new ResizeObserver(() => this.#resize());
    for (const screen of this.querySelectorAll('[data-menu-panel]')) this.#observer.observe(screen);

    this.on(this, 'click', (event) => {
      const target = /** @type {Element|null} */ (event.target);

      const opener = target?.closest?.('[data-menu-open]');
      if (opener instanceof HTMLElement) {
        event.preventDefault();
        this.#go('in', opener.dataset.menuOpen || '');
        return;
      }

      if (target?.closest?.('[data-menu-back]')) {
        event.preventDefault();
        if (this.#stack.length > 0) this.#go('out');
      }
    });
  }

  /** @returns {HTMLElement|null} The drawer body that scrolls the menu. */
  #scroller() {
    return /** @type {HTMLElement|null} */ (this.closest('[data-lenis-prevent]'));
  }

  /** @returns {HTMLElement|null} */
  #activeScreen() {
    return /** @type {HTMLElement|null} */ (this.querySelector('[data-menu-panel][data-active]'));
  }

  /**
   * Moves one level in or out without moving the page under the finger: the
   * incoming screen is placed where the drawer is scrolled to (going in) or
   * the drawer is scrolled back to where the parent was left while the
   * outgoing screen is shifted to stay put (going out). Once the slide is
   * over and the other screens are hidden, the offsets are folded back into
   * the scroll position, which cannot be seen.
   *
   * @param {'in'|'out'} direction
   * @param {string} [id]
   */
  #go(direction, id = '') {
    const body = this.#scroller();
    const from = this.#activeScreen();
    const scroll = body ? body.scrollTop : 0;
    const navTop = body
      ? this.getBoundingClientRect().top - body.getBoundingClientRect().top + scroll
      : 0;

    clearTimeout(this.#settleTimer);
    this.#clearShifts();
    this.#moving = true;

    if (direction === 'in') {
      this.#positions.push(scroll);
      this.#stack.push(id);
    } else {
      this.#stack.pop();
    }

    this.#applySlideState();

    const to = this.#activeScreen();

    if (direction === 'in') {
      to?.style.setProperty('--screen-shift', `${Math.max(0, scroll - navTop)}px`);
      this.#resize();
    } else {
      const restore = this.#positions.pop() ?? 0;
      from?.style.setProperty('--screen-shift', `${restore - scroll}px`);
      this.#resize();
      if (body) body.scrollTop = restore;
    }

    this.#settleTimer = window.setTimeout(() => this.#settle(), this.#slideDuration() + 40);
  }

  #settle() {
    clearTimeout(this.#settleTimer);
    const body = this.#scroller();
    const shift = parseFloat(this.#activeScreen()?.style.getPropertyValue('--screen-shift') || '0') || 0;

    this.#moving = false;
    this.#clearShifts();
    if (body && shift) body.scrollTop -= shift;
    this.#resize();
  }

  #clearShifts() {
    for (const screen of this.querySelectorAll('[data-menu-panel]')) {
      /** @type {HTMLElement} */ (screen).style.removeProperty('--screen-shift');
    }
  }

  /** @returns {number} */
  #slideDuration() {
    const value = getComputedStyle(this).getPropertyValue('--panel-speed').trim();
    const number = parseFloat(value) || 0;
    return value.endsWith('ms') ? number : number * 1000;
  }

  #resize() {
    const screen = this.#activeScreen();
    if (!screen) return;

    const end = parseFloat(getComputedStyle(this).paddingBlockEnd) || 0;
    let height = screen.offsetTop + screen.scrollHeight + end;

    if (this.#moving) {
      for (const other of this.querySelectorAll('[data-menu-panel]')) {
        const el = /** @type {HTMLElement} */ (other);
        if (!el.style.getPropertyValue('--screen-shift')) continue;
        height = Math.max(height, el.offsetTop + el.scrollHeight + end);
      }
      height = Math.max(height, this.offsetHeight);
    }

    this.style.blockSize = `${Math.ceil(height)}px`;
  }

  /** @param {boolean} [measure] */
  #applySlideState(measure = true) {
    const active = this.#stack[this.#stack.length - 1] || null;

    for (const screen of this.querySelectorAll('[data-menu-panel]')) {
      const name = /** @type {HTMLElement} */ (screen).dataset.menuPanel || '';
      const isRoot = screen.hasAttribute('data-menu-root');
      const isActive = active === null ? isRoot : name === active;
      // Screens under the active one in the stack wait off to the start side,
      // so going deeper pushes them away and going back pulls them in again.
      const isBehind = !isActive && (isRoot || this.#stack.slice(0, -1).includes(name));

      screen.toggleAttribute('data-active', isActive);
      screen.toggleAttribute('data-behind', isBehind);
      screen.toggleAttribute('inert', !isActive);
    }

    this.dataset.depth = String(this.#stack.length);
    if (measure) this.#resize();

    if (this.#stack.length === 0) return;

    const screen = this.querySelector('[data-menu-panel][data-active]');
    /** @type {HTMLElement|null} */ (screen?.querySelector('[data-menu-back]'))?.focus({
      preventScroll: true
    });
  }
}

defineComponent('mobile-nav', MobileNav);

export default { NavMenu, NavDisclosure, MobileNav };

export class MarketPicker extends BaseComponent {
  /** @type {number|undefined} */
  #closeTimer;

  /** @type {number|undefined} */
  #settleTimer;

  static requiredRefs = ['trigger', 'menu'];

  setup() {
    this.on(this.refs.trigger, 'click', () => this.toggle());

    if (this.refs.filter) {
      this.on(this.refs.filter, 'input', () => this.#filter());
      this.on(this.refs.filter, 'keydown', (event) => {
        if (event.key === 'Enter') event.preventDefault();
      });
    }

    this.on(this, 'keydown', (event) => {
      if (event.key !== 'Escape' || !this.open) return;
      event.stopPropagation();
      this.close();
      /** @type {HTMLElement} */ (this.refs.trigger).focus({ preventScroll: true });
    });

    this.on(document, 'click', (event) => {
      if (this.contains(/** @type {Node} */ (event.target))) return;
      this.close();
    });

    this.on(document, EVENTS.OVERLAY_OPEN, () => this.close());
  }

  /** @returns {boolean} */
  get open() {
    return !this.refs.menu.hasAttribute('hidden');
  }

  toggle() {
    this.open ? this.close() : this.show();
  }

  show() {
    clearTimeout(this.#closeTimer);

    this.refs.menu.removeAttribute('hidden');
    this.refs.trigger.setAttribute('aria-expanded', 'true');

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (this.refs.menu.hasAttribute('hidden')) return;
        this.refs.menu.setAttribute('data-open', '');

        const settle = () => this.refs.menu.setAttribute('data-settled', '');

        if (prefersReducedMotion()) {
          settle();
          return;
        }

        this.refs.menu.addEventListener('transitionend', settle, { once: true });
        this.#settleTimer = window.setTimeout(settle, 500);
      });
    });

    const filter = /** @type {HTMLElement|undefined} */ (this.refs.filter);
    if (filter && getComputedStyle(filter).display !== 'none') {
      filter.focus({ preventScroll: true });
      return;
    }

    /** @type {HTMLElement|null} */ (this.refs.menu.querySelector('[data-option]'))?.focus({
      preventScroll: true,
    });
  }

  close() {
    if (!this.open) return;

    clearTimeout(this.#settleTimer);
    this.refs.menu.removeAttribute('data-settled');
    this.refs.menu.removeAttribute('data-open');
    this.refs.trigger.setAttribute('aria-expanded', 'false');

    const finish = () => this.refs.menu.setAttribute('hidden', '');

    if (prefersReducedMotion()) {
      finish();
      return;
    }

    this.refs.menu.addEventListener('transitionend', finish, { once: true });
    this.#closeTimer = window.setTimeout(finish, 400);
  }

  #filter() {
    const term = /** @type {HTMLInputElement} */ (this.refs.filter).value.trim().toLowerCase();
    let shown = 0;

    for (const option of this.refs.menu.querySelectorAll('[data-option]')) {
      const label = /** @type {HTMLElement} */ (option).dataset.label?.toLowerCase() || '';
      const match = label.includes(term);
      option.closest('li')?.toggleAttribute('hidden', !match);
      if (match) shown += 1;
    }

    this.refs.empty?.toggleAttribute('hidden', shown > 0);
  }
}

defineComponent('market-picker', MarketPicker);

export class AccountAnchor extends BaseComponent {
  static POPOVER_QUERY = '(min-width: 751px)';

  static GAP = 8;

  static MIN_EDGE = 12;

  /** @type {HTMLElement|null} */
  #account = null;

  /** @type {boolean} */
  #styled = false;

  /** @type {boolean} */
  #open = false;

  setup() {
    this.#account = this.querySelector('shopify-account');
    if (!this.#account) return;

    this.on(this.#account, 'open', () => {
      this.#open = true;
      this.#injectPlacementRule();
      this.place();
    });

    this.on(this.#account, 'close', () => {
      this.#open = false;
    });

    const reposition = rafThrottle(() => {
      if (this.#open) this.place();
    });

    this.on(window, 'resize', reposition);
    this.on(window, 'scroll', reposition, { passive: true });
  }

  teardown() {
    this.#open = false;
    this.#styled = false;
  }

  place() {
    const account = this.#account;
    if (!account) return;

    const { POPOVER_QUERY, GAP, MIN_EDGE } = AccountAnchor;

    if (!matchesQuery(POPOVER_QUERY)) {
      account.style.removeProperty('--shopify-account-dialog-position-top');
      account.style.removeProperty('--account-sheet-inline-end');
      return;
    }

    const icon = account.getBoundingClientRect();

    const viewport = document.documentElement.clientWidth;

    const top = Math.max(MIN_EDGE, Math.round(icon.bottom + GAP));
    const trailing = isRTL() ? icon.left : viewport - icon.right;

    account.style.setProperty('--shopify-account-dialog-position-top', `${top}px`);
    account.style.setProperty(
      '--account-sheet-inline-end',
      `${Math.max(MIN_EDGE, Math.round(trailing))}px`
    );
  }

  #injectPlacementRule() {
    if (this.#styled) return;

    const root = this.#account?.shadowRoot;
    if (!root) return;

    const style = document.createElement('style');

    const nonce = /** @type {HTMLElement|null} */ (
      document.querySelector('style[nonce], script[nonce]')
    )?.nonce;
    if (nonce) style.nonce = nonce;

    style.textContent = `@media ${AccountAnchor.POPOVER_QUERY} {
  dialog[open] {
    inset-inline-end: var(--account-sheet-inline-end, var(--app-page-spacing));
  }
}`;

    root.appendChild(style);
    this.#styled = true;
  }
}

defineComponent('account-anchor', AccountAnchor);
