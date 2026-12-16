/** @module @theme/carousel */

import { BaseComponent, defineComponent } from '@theme/component';
import { EVENTS } from '@theme/events';
import { prefersReducedMotion, themeString, isRTL, isDesignMode } from '@theme/utilities';
import { renderControls, findExternalControls, toggleControls } from '@theme/carousel-controls';

const TABLET_QUERY = '(min-width: 750px)';

const DESKTOP_QUERY = '(min-width: 990px)';

/** @type {IntersectionObserver|null} */
const nearby =
  typeof IntersectionObserver === 'function'
    ? new IntersectionObserver(
        (entries) => {
          /** @type {Element[]} */
          const woken = [];
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            nearby?.unobserve(entry.target);
            if (!wakers.has(entry.target)) continue;
            wakers.delete(entry.target);
            woken.push(entry.target);
          }
          if (woken.length) CarouselSlider.wakeAll(woken);
        },
        { rootMargin: '100% 0px' }
      )
    : null;

/** @type {WeakMap<Element, () => void>} */
const wakers = new WeakMap();

/** @type {ResizeObserver|null} */
const resizing =
  typeof ResizeObserver === 'function'
    ? new ResizeObserver((entries) => CarouselSlider.refitAll(entries.map((entry) => entry.target)))
    : null;

const DEFAULTS = {
  slidesPerView: 1,

  slidesPerGroup: 0,

  speed: 500,

  loop: false,

  rewind: false,

  centeredSlides: false,

  direction: 'horizontal',

  autoplay: false,

  pagination: null,

  keyboard: true,

  drag: true,

  freeMode: false,

  mousewheel: true,

  reveal: true,

  breakpoints: null
};

const DRAG_THRESHOLD = 5;

const LONG_SWIPE_RATIO = 0.5;

const SHORT_SWIPE_MS = 300;

const RESISTANCE_RATIO = 0.85;

const MOMENTUM_MS = 1000;

const MOMENTUM_EASING = 'cubic-bezier(0.33, 0.66, 0.66, 1)';

const MIN_VELOCITY = 0.02;

const VELOCITY_WINDOW = 100;

const WHEEL_GESTURE_GAP = 150;

const KEEP_DEFAULT = 'input, select, option, textarea, button, video, label, [contenteditable]';

const EPSILON = 1;

/** @type {Record<'horizontal'|'vertical', {offset: 'offsetLeft'|'offsetTop', size: 'offsetWidth'|'offsetHeight', client: 'clientWidth'|'clientHeight'}>} */
const AXIS = {
  horizontal: { offset: 'offsetLeft', size: 'offsetWidth', client: 'clientWidth' },
  vertical: { offset: 'offsetTop', size: 'offsetHeight', client: 'clientHeight' }
};

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
function bound(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export class CarouselSlider extends BaseComponent {
  static requiredRefs = ['track'];

  static observedAttributes = ['data-options'];

  /** @type {HTMLElement[]} */
  #real = [];

  /** @type {HTMLElement[]} */
  #slides = [];

  /** @type {number[]} */
  #positions = [];

  #sizes = [];

  #viewport = 0;

  #limit = 0;

  #index = 0;

  #clones = 0;

  #looping = false;

  #rewinding = false;

  #perView = 1;

  #position = 0;

  #dragging = false;

  #interacted = false;

  #ready = false;

  #armed = false;

  #reach = 0;

  /** @type {MediaQueryList|null} */
  #tablet = null;

  /** @type {MediaQueryList|null} */
  #desktop = null;

  #watchingResize = false;

  /** @type {MutationObserver|null} */
  #mutations = null;

  #rearranging = false;

  /** @type {number|undefined} */
  #autoplayTimer;

  /** @type {IntersectionObserver|null} */
  #visibility = null;

  #offscreen = false;

  #near = false;

  /** @type {number|undefined} */
  #frame;

  /** @type {number|undefined} */
  #settleTimer;

  #external = { previous: null, next: null, current: null, total: null, bar: null };

  /** @type {HTMLElement[]} */
  #dots = [];

  /** @type {Record<string, any>|null} */
  #options = null;

  #controlsBound = false;

  #trackBound = false;

  #gliding = false;

  /** @type {{ time: number, dir: number }} */
  #wheel = { time: -Infinity, dir: 0 };

  /** @type {number|undefined} */
  #wheelTimer;

  #suppressClick = false;

  #pointer = {
    id: /** @type {number|null} */ (null),
    x: 0,
    y: 0,
    start: 0,
    time: 0,
    decided: false,
    stopped: false,
    /** @type {{ p: number, t: number }[]} */
    samples: []
  };

  setup() {
    this.#options = null;

    this.#controlsBound = false;
    this.#trackBound = false;

    this.#tablet = window.matchMedia(TABLET_QUERY);
    this.#desktop = window.matchMedia(DESKTOP_QUERY);

    this.#external = findExternalControls(this.id);

    this.on(this.#tablet, 'change', () => this.#near && this.#sync());
    this.on(this.#desktop, 'change', () => this.#near && this.#sync());

    this.#seedSlideVars();
    this.#bindControls();
    this.#watchSlides();

    this.#near = false;
    if (!nearby || isDesignMode()) {
      this.#near = true;
      this.#sync();
    } else {
      wakers.set(this, true);
      nearby.observe(this);
    }
  }

  teardown() {
    nearby?.unobserve(this);
    wakers.delete(this);
    this.#near = false;
    this.#mutations?.disconnect();
    this.#mutations = null;
    this.#visibility?.disconnect();
    this.#visibility = null;
    this.#offscreen = false;
    this.#stop();
  }

  sectionUnloaded() {
    this.#stop();
  }

  /** @param {CustomEvent} event */
  blockSelected(event) {
    const target = /** @type {Node} */ (event.target);
    const index = this.#real.findIndex((slide) => slide === target || slide.contains(target));
    if (index < 0) return;

    this.#pauseAutoplay();
    this.go(index);
  }

  blockDeselected() {
    this.#playAutoplay();
  }

  /** @returns {Record<string, any>} */
  get options() {
    if (this.#options) return this.#options;

    const raw = this.dataset.options;
    let authored = {};

    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') authored = parsed;
      } catch (error) {
        console.error('[theme] <carousel-slider> could not parse data-options.', error, raw);
      }
    }

    const theme = /** @type {any} */ (window).Theme?.carousel;
    this.#options = { ...DEFAULTS, ...(theme && typeof theme === 'object' ? theme : {}), ...authored };
    return this.#options;
  }

  /** @returns {HTMLElement} */
  get track() {
    const ref = this.refs.track;
    return /** @type {HTMLElement} */ (Array.isArray(ref) ? ref[0] : ref);
  }

  /** @returns {HTMLElement[]} */
  get slides() {
    return this.#real;
  }

  /** @returns {number} */
  get index() {
    if (!this.#looping) return this.#index;

    const total = this.#real.length;
    return (((this.#index - this.#clones) % total) + total) % total;
  }

  /** @returns {boolean} */
  get running() {
    return this.hasAttribute('data-running');
  }

  /** @returns {'horizontal'|'vertical'} */
  get direction() {
    const authored = this.dataset.direction || this.options.direction;
    return authored === 'vertical' ? 'vertical' : 'horizontal';
  }

  next() {
    this.#step(1);
  }

  previous() {
    this.#step(-1);
  }

  /**
   * @param {number} index 0-based, among the authored slides.
   * @param {Object} [options]
   * @param {boolean} [options.instant] Skip the transition.
   */
  go(index, { instant = false } = {}) {
    this.#goTo(this.#looping ? index + this.#clones : index, { instant });
  }

  refresh() {
    if (!this.running) {
      if (this.#near) this.#sync();
      return;
    }

    this.#rebuild();
  }

  /** @param {string} name */
  attributeChanged(name) {
    if (name !== 'data-options') return;

    this.#options = null;
    if (this.running) this.#rebuild();
  }

  /** @returns {boolean} */
  get #shouldRun() {
    const wide = this.#desktop?.matches ?? true;
    const layout = wide
      ? this.dataset.layout || 'carousel'
      : this.dataset.layoutMobile || this.dataset.layout || 'carousel';

    return layout === 'carousel';
  }

  #sync() {
    if (this.#shouldRun) this.#start();
    else this.#stop();
  }

  #start() {
    const track = this.track;
    if (!track) return;

    if (this.running) {
      this.#refit();
      return;
    }

    this.#beginStart();
    this.#measure(this.#perView);
    this.#finishStart();
  }

  /** @param {Element[]} elements */
  static wakeAll(elements) {
    /** @type {CarouselSlider[]} */
    const starting = [];

    for (const element of elements) {
      if (!(element instanceof CarouselSlider) || !element.isConnected) continue;
      element.#near = true;

      if (!element.#shouldRun) {
        element.#stop();
      } else if (element.running) {
        element.#refit();
      } else if (element.track) {
        starting.push(element);
      }
    }

    const perViews = starting.map((carousel) => carousel.#readPerView());
    starting.forEach((carousel, index) => carousel.#beginStart(perViews[index]));
    starting.forEach((carousel, index) => carousel.#measure(perViews[index]));
    starting.forEach((carousel) => carousel.#finishStart());
  }

  /** @param {number} [perView] Read beforehand when starting in a batch. */
  #beginStart(perView) {
    this.setAttribute('data-direction', this.direction);
    this.setAttribute('data-running', '');

    this.#build(perView);
  }

  #finishStart() {
    const track = this.track;
    if (!track) return;

    if (this.options.keyboard !== false && !track.hasAttribute('tabindex')) {
      track.setAttribute('tabindex', '0');
      track.setAttribute('data-carousel-tabindex', '');
    }

    this.#bindTrack();
    this.#watchResize();
    this.#renderPagination();
    this.#goTo(this.#looping ? this.#clones : 0, { instant: true });

    const active = !this.hasAttribute('data-locked');
    toggleControls(this.#controls, active);

    this.#pagination?.toggleAttribute('data-carousel-active', active);

    this.#playAutoplay();
  }

  #stop() {
    this.#pauseAutoplay();
    resizing?.unobserve(this);
    this.#watchingResize = false;

    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;
    clearTimeout(this.#settleTimer);

    if (!this.running) return;

    this.#removeClones();

    const track = this.track;
    if (track) {
      track.style.transform = '';
      track.style.transitionDuration = '';
      track.classList.remove('is-dragging');

      if (track.hasAttribute('data-carousel-tabindex')) {
        track.removeAttribute('tabindex');
        track.removeAttribute('data-carousel-tabindex');
      }
    }

    this.#disarm();

    for (const slide of this.#real) slide.removeAttribute('data-active');

    this.#dots = [];
    const pagination = this.#pagination;
    if (pagination) {
      pagination.replaceChildren();
      pagination.removeAttribute('data-carousel-active');
    }

    this.removeAttribute('data-running');
    this.removeAttribute('data-locked');
    this.#ready = false;

    toggleControls(this.#controls, false);
    if (this.refs.pause) /** @type {HTMLElement} */ (this.refs.pause).hidden = true;
  }

  /** @param {number} [perView] Slides per view, when it was read beforehand. */
  #build(perView = this.#readPerView()) {
    const track = this.track;

    this.#removeClones();

    this.#real = /** @type {HTMLElement[]} */ (Array.from(track.children));
    this.#slides = this.#real;

    const total = this.#real.length;

    this.#real.forEach((slide, position) => {
      slide.setAttribute('role', 'group');
      slide.setAttribute('aria-roledescription', 'slide');
      if (!slide.hasAttribute('aria-label')) {
        slide.setAttribute('aria-label', `${position + 1} / ${total}`);
      }
    });

    this.#perView = perView;
    const locked = total <= Math.floor(this.#perView) || total < 2;
    this.toggleAttribute('data-locked', locked);

    if (locked) {
      this.#looping = false;
      this.#rewinding = false;
    } else {
      this.#buildLoop();
    }

    this.#arm();
  }

  #buildLoop() {
    const options = this.options;
    const total = this.#real.length;
    const needed = Math.ceil(this.#perView) * 2;

    this.#looping = Boolean(options.loop) && total >= needed;
    this.#rewinding = Boolean(options.rewind) || (Boolean(options.loop) && !this.#looping);

    if (!this.#looping) {
      this.#clones = 0;
      return;
    }

    this.#clones = Math.min(total, Math.ceil(this.#perView) + 1);

    const track = this.track;
    const head = this.#real.slice(0, this.#clones).map((slide) => this.#clone(slide));
    const tail = this.#real.slice(-this.#clones).map((slide) => this.#clone(slide));

    this.#rearrange(() => {
      track.append(...head);
      track.prepend(...tail);
    });

    this.#slides = /** @type {HTMLElement[]} */ (Array.from(track.children));
  }

  /**
   * @param {HTMLElement} slide
   * @returns {HTMLElement}
   */
  #clone(slide) {
    const copy = /** @type {HTMLElement} */ (slide.cloneNode(true));

    copy.setAttribute('data-carousel-clone', '');
    copy.setAttribute('aria-hidden', 'true');
    copy.setAttribute('inert', '');
    copy.removeAttribute('role');
    copy.removeAttribute('id');
    copy.removeAttribute('data-active');
    copy.removeAttribute('data-motion-armed');
    copy.removeAttribute('data-motion-revealed');
    for (const prop of ['opacity', 'transform', 'clip-path', 'filter', 'translate', 'scale', 'rotate']) {
      copy.style.removeProperty(prop);
    }

    for (const node of copy.querySelectorAll('[id]')) node.removeAttribute('id');

    for (const media of copy.querySelectorAll('[autoplay]')) media.removeAttribute('autoplay');

    for (const effect of copy.querySelectorAll('motion-effect')) {
      effect.setAttribute('data-effect', 'none');
      effect.removeAttribute('data-motion-pending');
      effect.setAttribute('data-motion-revealed', '');
      /** @type {HTMLElement} */ (effect).style.removeProperty('opacity');
      /** @type {HTMLElement} */ (effect).style.removeProperty('transform');
      /** @type {HTMLElement} */ (effect).style.removeProperty('clip-path');
    }

    return copy;
  }

  #removeClones() {
    const track = this.track;
    if (!track) return;

    const clones = track.querySelectorAll(':scope > [data-carousel-clone]');
    if (clones.length) this.#rearrange(() => clones.forEach((clone) => clone.remove()));

    this.#clones = 0;
    this.#looping = false;
    this.#slides = this.#real;
  }

  /** @param {() => void} work */
  #rearrange(work) {
    this.#rearranging = true;

    try {
      work();
    } finally {
      queueMicrotask(() => {
        this.#rearranging = false;
      });
    }
  }

  /** @returns {number} */
  #readPerView() {
    const declared = Number.parseFloat(getComputedStyle(this).getPropertyValue('--carousel-slides'));
    if (Number.isFinite(declared) && declared > 0) return declared;

    const fallback = Number(this.options.slidesPerView);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 1;
  }

  /** @param {number} [perView] Already read for this start; omitted, it is read again. */
  #measure(perView = this.#readPerView()) {
    const track = this.track;
    const axis = AXIS[this.direction];
    const slides = this.#slides;

    this.#perView = perView;

    if (!slides.length) {
      this.#positions = [];
      this.#sizes = [];
      this.#viewport = 0;
      this.#limit = 0;
      return;
    }

    const origin = slides[0][axis.offset];

    this.#positions = slides.map((slide) => Math.abs(slide[axis.offset] - origin));
    this.#sizes = slides.map((slide) => slide[axis.size]);
    this.#viewport = track[axis.client];

    const content = this.#positions[this.#positions.length - 1] + this.#sizes[this.#sizes.length - 1];

    this.#limit = Math.max(0, content - this.#viewport);
  }

  /**
   * @param {number} index
   * @returns {number}
   */
  #positionFor(index) {
    const slides = this.#slides;
    const bounded = bound(index, 0, slides.length - 1);
    let position = this.#positions[bounded] ?? 0;

    if (this.options.centeredSlides) position -= (this.#viewport - (this.#sizes[bounded] ?? 0)) / 2;

    if (this.#looping) return position;

    return bound(position, 0, this.#limit);
  }

  /** @returns {number} */
  get #lastIndex() {
    if (this.#looping) return this.#slides.length - 1;
    if (this.options.centeredSlides) return this.#slides.length - 1;

    for (let index = 0; index < this.#positions.length; index += 1) {
      if (this.#positions[index] >= this.#limit - EPSILON) return index;
    }

    return Math.max(0, this.#positions.length - 1);
  }

  get #pageCount() {
    return this.#looping ? this.#real.length : this.#lastIndex + 1;
  }

  get #pageIndex() {
    return this.#looping ? this.index : bound(this.#index, 0, this.#lastIndex);
  }

  /** @returns {number} */
  get #group() {
    const authored = Number(this.#atBreakpoint('slidesPerGroup'));
    if (Number.isFinite(authored) && authored > 0) return Math.max(1, Math.round(authored));

    return this.direction === 'vertical' ? Math.max(1, Math.ceil(this.#perView)) : 1;
  }

  /** @returns {{ sticky: boolean }|null} */
  get #freeMode() {
    const free = this.options.freeMode;
    if (!free) return null;
    return { sticky: typeof free === 'object' && Boolean(free.sticky) };
  }

  /**
   * @param {string} key
   * @returns {any}
   */
  #atBreakpoint(key) {
    const options = this.options;
    const breakpoints = options.breakpoints || {};
    let value = options[key];

    if (this.#tablet?.matches && breakpoints['750']?.[key] != null) value = breakpoints['750'][key];
    if (this.#desktop?.matches && breakpoints['990']?.[key] != null) value = breakpoints['990'][key];

    return value;
  }

  /**
   * @param {number} index Index into `#slides`, clones included.
   * @param {Object} [options]
   * @param {boolean} [options.instant]
   */
  #goTo(index, { instant = false } = {}) {
    if (!this.running) return;

    let target = index;

    if (this.#looping) {
      target = bound(target, 0, this.#slides.length - 1);
    } else if (this.#rewinding) {
      const last = this.#lastIndex;
      target = target < 0 ? last : target > last ? 0 : target;
    } else {
      target = bound(target, 0, this.#lastIndex);
    }

    this.#gliding = false;
    clearTimeout(this.#wheelTimer);

    const changed = target !== this.#index || !this.#ready;
    this.#index = target;

    this.#translate(this.#positionFor(target), { instant });
    this.#update({ changed });
    this.#settle();
  }

  /** @param {number} direction 1 or -1. */
  #step(direction) {
    if (!this.running || this.hasAttribute('data-locked')) return;

    this.#onInteract();

    const step = this.#group * direction;

    if (!this.#looping && !this.#rewinding) {
      const last = this.#lastIndex;
      const target = bound(this.#index + step, 0, last);
      if (target === this.#index) return;
      this.#goTo(target);
      return;
    }

    this.#goTo(this.#index + step);
  }

  /**
   * @param {number} position Unsigned distance from the first slide.
   * @param {Object} [options]
   * @param {boolean} [options.instant]
   * @param {number} [options.duration] Overrides the speed, in ms. A glide uses it.
   * @param {string} [options.easing] Overrides the stylesheet's easing. A glide uses it.
   */
  #translate(position, { instant = false, duration, easing = '' } = {}) {
    const track = this.track;
    const speed = instant || prefersReducedMotion() ? 0 : (duration ?? (Number(this.options.speed) || 0));

    const sign = this.direction === 'horizontal' && isRTL() ? 1 : -1;
    const value = sign * position;

    this.#position = position;
    track.style.transitionDuration = `${speed}ms`;
    track.style.transitionTimingFunction = easing;
    track.style.transform =
      this.direction === 'vertical' ? `translate3d(0, ${value}px, 0)` : `translate3d(${value}px, 0, 0)`;
  }

  /**
   * @param {number} position
   * @returns {number}
   */
  #nearest(position) {
    const limit = this.#looping ? this.#slides.length - 1 : this.#lastIndex;
    let best = 0;
    let smallest = Infinity;

    for (let index = 0; index <= limit; index += 1) {
      const distance = Math.abs(this.#positionFor(index) - position);
      if (distance < smallest) {
        smallest = distance;
        best = index;
      }
    }

    return best;
  }

  #settle() {
    clearTimeout(this.#settleTimer);
    if (!this.#looping) return;

    const speed = prefersReducedMotion() ? 0 : Number(this.options.speed) || 0;
    this.#settleTimer = setTimeout(() => this.#wrap(), speed + 50);
  }

  #wrap() {
    if (!this.#looping || this.#dragging) return;

    const total = this.#real.length;
    let index = this.#index;

    if (index < this.#clones) index += total;
    else if (index >= this.#clones + total) index -= total;
    else return;

    const shift = index > this.#index ? this.#loopSpan : -this.#loopSpan;
    this.#index = index;
    this.#translate(this.#position + shift, { instant: true });

    this.#markActive();

    this.#reveal();
  }

  #markActive() {
    for (const [position, slide] of this.#slides.entries()) {
      slide.toggleAttribute('data-active', position === this.#index);
    }
  }

  /** @returns {import('@theme/carousel-controls').ControlRefs} */
  get #controls() {
    return {
      previous: /** @type {any} */ (this.refs.previous) || this.#external.previous,
      next: /** @type {any} */ (this.refs.next) || this.#external.next,
      current: /** @type {any} */ (this.refs.current) || this.#external.current,
      total: /** @type {any} */ (this.refs.total) || this.#external.total,
      bar: /** @type {any} */ (this.refs.bar) || this.#external.bar
    };
  }

  /** @returns {HTMLElement|null} */
  get #pagination() {
    if (this.refs.pagination) return /** @type {any} */ (this.refs.pagination);
    if (!this.id) return null;

    return document.querySelector(`[data-carousel-for="${CSS.escape(this.id)}"][data-ref="pagination"]`);
  }

  /** @returns {HTMLElement|null} */
  get #thumbnails() {
    if (this.refs.thumbnails) return /** @type {any} */ (this.refs.thumbnails);
    if (!this.id) return null;

    return document.querySelector(`[data-carousel-for="${CSS.escape(this.id)}"][data-ref="thumbnails"]`);
  }

  /** @returns {HTMLElement[]} */
  get #thumbs() {
    const strip = this.#thumbnails;
    return strip ? /** @type {HTMLElement[]} */ (Array.from(strip.querySelectorAll('[data-thumbnail]'))) : [];
  }

  /**
   * @param {Object} [options]
   * @param {boolean} [options.changed] Whether the position actually moved.
   */
  #update({ changed = true } = {}) {
    const current = this.index;
    const total = this.#real.length;
    const pageIndex = this.#pageIndex;
    const pageCount = this.#pageCount;
    const ends = !this.#looping && !this.#rewinding;

    const progress = this.#limit > 0 ? bound(this.#position / this.#limit, 0, 1) : 1;

    renderControls(this.#controls, current + 1, total, progress);

    const { previous, next } = this.#controls;
    if (previous instanceof HTMLButtonElement) previous.disabled = ends && pageIndex === 0;
    if (next instanceof HTMLButtonElement) next.disabled = ends && pageIndex >= pageCount - 1;

    previous?.classList.toggle('carousel-button--disabled', ends && pageIndex === 0);
    next?.classList.toggle('carousel-button--disabled', ends && pageIndex >= pageCount - 1);

    this.#markActive();
    this.#reveal();
    this.#updatePagination(pageIndex, pageCount, progress);
    this.#updateThumbs(current);

    if (changed) {
      const status = this.refs.status;
      if (status) {
        /** @type {HTMLElement} */ (status).textContent = themeString(
          'carouselPosition',
          `${current + 1} / ${total}`,
          { index: current + 1, count: total }
        );
      }

      this.dispatch(EVENTS.CAROUSEL_CHANGE, { index: current, count: total });
    }

    this.#ready = true;
  }

  /** @returns {'bullets'|'fraction'|'progressbar'|null} */
  get #paginationType() {
    const type = this.options.pagination?.type;
    return type === 'fraction' || type === 'progressbar' || type === 'bullets' ? type : null;
  }

  #renderPagination() {
    const element = this.#pagination;
    const type = this.#paginationType;

    this.#dots = [];
    if (!element) return;

    if (!type || this.hasAttribute('data-locked')) {
      element.replaceChildren();
      return;
    }

    if (type === 'bullets') {
      const dots = Array.from({ length: this.#pageCount }, (_, position) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'carousel-shell__dot';
        dot.setAttribute('aria-label', themeString('carouselPosition', `${position + 1}`, {
          index: position + 1,
          count: this.#pageCount
        }));
        return dot;
      });

      element.replaceChildren(...dots);
      this.#dots = dots;
      return;
    }

    if (type === 'fraction') {
      element.replaceChildren();
      const current = document.createElement('span');
      current.className = 'carousel-shell__fraction-current';
      const separator = document.createTextNode(' / ');
      const count = document.createElement('span');
      count.className = 'carousel-shell__fraction-total';
      element.append(current, separator, count);
      return;
    }

    const fill = document.createElement('span');
    fill.className = 'carousel-shell__progress-fill';
    element.replaceChildren(fill);
  }

  /**
   * @param {number} pageIndex
   * @param {number} pageCount
   * @param {number} progress
   */
  #updatePagination(pageIndex, pageCount, progress) {
    const element = this.#pagination;
    const type = this.#paginationType;
    if (!element || !type) return;

    if (type === 'bullets') {
      if (this.#dots.length !== pageCount) this.#renderPagination();

      this.#dots.forEach((dot, position) => {
        dot.classList.toggle('carousel-shell__dot--active', position === pageIndex);
        dot.setAttribute('aria-current', position === pageIndex ? 'true' : 'false');
      });
      return;
    }

    if (type === 'fraction') {
      const current = element.querySelector('.carousel-shell__fraction-current');
      const count = element.querySelector('.carousel-shell__fraction-total');
      if (current) current.textContent = String(this.index + 1).padStart(2, '0');
      if (count) count.textContent = String(this.#real.length).padStart(2, '0');
      return;
    }

    const fill = /** @type {HTMLElement|null} */ (element.querySelector('.carousel-shell__progress-fill'));
    if (!fill) return;

    const filled = pageCount > 0 ? (pageIndex + 1) / pageCount : progress;
    fill.style.transform = `scaleX(${filled})`;
  }

  /** @param {number} current */
  #updateThumbs(current) {
    const thumbs = this.#thumbs;
    if (!thumbs.length) return;

    thumbs.forEach((thumb, position) => {
      thumb.setAttribute('aria-current', position === current ? 'true' : 'false');
    });

    const active = thumbs[current];
    const strip = this.#thumbnails;
    if (!active || !strip) return;

    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';

    if (strip.scrollHeight > strip.clientHeight + EPSILON) {
      strip.scrollTo({ top: active.offsetTop - (strip.clientHeight - active.offsetHeight) / 2, behavior });
    } else if (strip.scrollWidth > strip.clientWidth + EPSILON) {
      strip.scrollTo({ left: active.offsetLeft - (strip.clientWidth - active.offsetWidth) / 2, behavior });
    }
  }

  #arm() {
    const speed = Number(this.options.speed);
    this.style.setProperty('--carousel-speed', `${Number.isFinite(speed) && speed >= 0 ? speed : 500}ms`);

    const wanted = this.options.reveal !== false && !prefersReducedMotion() && !this.hasAttribute('data-locked');

    if (!wanted) {
      this.#disarm();
      return;
    }

    this.#armed = true;
    for (const slide of this.#slides) slide.setAttribute('data-motion-armed', '');
  }

  #disarm() {
    this.#armed = false;

    for (const slide of this.#slides) {
      slide.removeAttribute('data-motion-armed');
      slide.removeAttribute('data-motion-revealed');
    }
  }

  #reveal() {
    if (!this.#armed) return;

    const visible = this.#inView();

    for (const [position, slide] of this.#slides.entries()) {
      slide.toggleAttribute('data-motion-revealed', visible.has(this.#realIndexAt(position)));
    }
  }

  /**
   * @param {number} [from] The track position to measure from. Defaults to the
   *   resting position of the current index.
   * @param {number} [margin] Extra distance either side that counts as in view.
   * @returns {Set<number>} Indices into `#real`.
   */
  #inView(from = this.#freeMode ? this.#position : this.#positionFor(this.#index), margin = 0) {
    const visible = new Set();

    const origin = from - margin;
    const edge = from + this.#viewport + margin;

    for (let position = 0; position < this.#slides.length; position += 1) {
      const start = this.#positions[position] ?? 0;
      const stop = start + (this.#sizes[position] ?? 0);

      if (stop > origin + EPSILON && start < edge - EPSILON) visible.add(this.#realIndexAt(position));
    }

    return visible;
  }

  /** @param {number} position The track's current translate. */
  #revealAhead(position) {
    this.#reach = position;
    if (!this.#armed) return;

    const visible = this.#inView(position, this.#viewport);

    for (const [index, slide] of this.#slides.entries()) {
      if (visible.has(this.#realIndexAt(index))) slide.setAttribute('data-motion-revealed', '');
    }
  }

  /**
   * @param {number} position Index into `#slides`, clones included.
   * @returns {number} Index into `#real`.
   */
  #realIndexAt(position) {
    const total = this.#real.length;
    if (!this.#looping || total === 0) return position;

    return (((position - this.#clones) % total) + total) % total;
  }

  #bindControls() {
    if (this.#controlsBound) return;
    this.#controlsBound = true;

    const { previous, next } = this.#controls;

    if (previous) this.on(previous, 'click', () => this.previous());
    if (next) this.on(next, 'click', () => this.next());

    const pagination = this.#pagination;
    if (pagination) {
      this.on(pagination, 'click', (event) => {
        const dot = /** @type {HTMLElement|null} */ (event.target)?.closest?.('.carousel-shell__dot');
        if (!dot) return;

        const position = this.#dots.indexOf(/** @type {HTMLElement} */ (dot));
        if (position < 0) return;

        this.#onInteract();
        this.go(position);
      });
    }

    const strip = this.#thumbnails;
    if (strip) {
      this.on(strip, 'click', (event) => {
        const thumb = /** @type {HTMLElement|null} */ (event.target)?.closest?.('[data-thumbnail]');
        if (!thumb) return;

        const position = this.#thumbs.indexOf(/** @type {HTMLElement} */ (thumb));
        if (position < 0) return;

        event.preventDefault();
        this.#onInteract();
        this.go(position);
      });
    }

    const pause = this.refs.pause;
    if (pause) this.on(pause, 'click', () => this.#toggleAutoplay());

    const autoplay = this.options.autoplay;
    if (autoplay && autoplay.pauseOnMouseEnter !== false) {
      this.on(this, 'mouseenter', () => this.#pauseAutoplay());
      this.on(this, 'mouseleave', () => this.#playAutoplay());
    }

    if (autoplay) {
      this.on(document, 'visibilitychange', () => {
        if (document.hidden) this.#pauseAutoplay();
        else this.#playAutoplay();
      });

      this.#visibility = new IntersectionObserver(([entry]) => {
        if (!entry) return;
        const offscreen = !entry.isIntersecting;
        if (offscreen === this.#offscreen) return;
        this.#offscreen = offscreen;
        if (offscreen) this.#pauseAutoplay();
        else this.#playAutoplay();
      });
      this.#visibility.observe(this);
    }
  }

  #bindTrack() {
    if (this.#trackBound) return;
    this.#trackBound = true;

    const track = this.track;

    if (this.options.keyboard !== false) {
      this.on(track, 'keydown', (event) => this.#onKeydown(/** @type {KeyboardEvent} */ (event)));
    }

    if (this.options.drag !== false) {
      this.on(this, 'pointerdown', (event) => this.#onPointerDown(/** @type {PointerEvent} */ (event)));
      this.on(window, 'pointermove', (event) => this.#onPointerMove(/** @type {PointerEvent} */ (event)));
      this.on(window, 'pointerup', (event) => this.#onPointerEnd(/** @type {PointerEvent} */ (event)));
      this.on(window, 'pointercancel', (event) => this.#onPointerEnd(/** @type {PointerEvent} */ (event)));
      this.on(track, 'dragstart', (event) => event.preventDefault());

      this.on(
        track,
        'click',
        (event) => {
          if (!this.#suppressClick) return;
          event.preventDefault();
          event.stopPropagation();
        },
        { capture: true }
      );
    }

    if (this.options.mousewheel !== false && this.direction === 'horizontal') {
      this.setAttribute('data-lenis-prevent-horizontal', '');
      this.on(this, 'wheel', (event) => this.#onWheel(/** @type {WheelEvent} */ (event)), { passive: false });
    }

    this.on(track, 'transitionend', (event) => {
      if (event.target !== track || /** @type {TransitionEvent} */ (event).propertyName !== 'transform') return;
      if (this.#gliding) {
        this.#gliding = false;
        clearTimeout(this.#settleTimer);
      }
      this.#wrap();
    });
  }

  #watchResize() {
    if (this.#watchingResize) resizing?.unobserve(this);
    this.#watchingResize = true;
    resizing?.observe(this);
  }

  /** @param {Element[]} elements */
  static refitAll(elements) {
    const carousels = /** @type {CarouselSlider[]} */ (
      elements.filter((element) => element instanceof CarouselSlider && element.isConnected && element.#watchingResize)
    );
    const before = carousels.map((carousel) => carousel.#perView);
    const perViews = carousels.map((carousel) => carousel.#readPerView());
    carousels.forEach((carousel, index) => carousel.#measure(perViews[index]));
    carousels.forEach((carousel, index) => {
      if (before[index] === carousel.#perView) carousel.#goTo(carousel.#index, { instant: true });
      else carousel.#rebuild();
    });
  }

  #refit() {
    const before = this.#perView;
    this.#measure();

    if (before === this.#perView) {
      this.#goTo(this.#index, { instant: true });
      return;
    }

    this.#rebuild();
  }

  #rebuild() {
    const current = this.index;

    this.#build();
    this.#measure(this.#perView);
    this.#renderPagination();

    const active = !this.hasAttribute('data-locked');
    toggleControls(this.#controls, active);
    this.#pagination?.toggleAttribute('data-carousel-active', active);

    this.#goTo(this.#looping ? current + this.#clones : current, { instant: true });
    this.#playAutoplay();
  }

  #watchSlides() {
    const track = this.track;
    if (!track) return;

    this.#mutations?.disconnect();

    this.#mutations = new MutationObserver((records) => {
      if (this.#rearranging) return;

      const content = records.some((record) =>
        [...record.addedNodes, ...record.removedNodes].some(
          (node) => node instanceof Element && !node.hasAttribute('data-carousel-clone')
        )
      );

      if (!content) return;

      this.refresh();
    });

    this.#mutations.observe(track, { childList: true });
  }

  /** @param {KeyboardEvent} event */
  #onKeydown(event) {
    const vertical = this.direction === 'vertical';

    /** @type {Record<string, () => void>} */
    const actions = {
      [vertical ? 'ArrowDown' : 'ArrowRight']: () => (isRTL() && !vertical ? this.previous() : this.next()),
      [vertical ? 'ArrowUp' : 'ArrowLeft']: () => (isRTL() && !vertical ? this.next() : this.previous()),
      Home: () => this.go(0),
      End: () => this.go(this.#real.length - 1)
    };

    const action = actions[event.key];
    if (!action) return;

    event.preventDefault();
    action();
  }

  /** @param {PointerEvent} event */
  #onPointerDown(event) {
    if (!event.isPrimary || event.button !== 0 || !this.running || this.hasAttribute('data-locked')) return;
    if (!this.#overTrack(event)) return;

    const target = /** @type {Element|null} */ (event.target);
    if (event.pointerType === 'mouse' && !target?.closest?.(KEEP_DEFAULT)) event.preventDefault();

    let stopped = false;
    if (this.#gliding) {
      this.#gliding = false;
      clearTimeout(this.#settleTimer);
      this.#translate(this.#liveTranslate(), { instant: true });
      stopped = true;
    }

    this.#pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: this.#position,
      time: event.timeStamp,
      decided: false,
      stopped,
      samples: []
    };
  }

  /**
   * @param {MouseEvent} event
   * @returns {boolean}
   */
  #overTrack(event) {
    const target = /** @type {Node|null} */ (event.target);
    const track = this.track;
    if (track.contains(target)) return true;
    if (target !== this) return false;

    const box = track.getBoundingClientRect();
    return this.direction === 'vertical'
      ? event.clientX >= box.left && event.clientX <= box.right
      : event.clientY >= box.top && event.clientY <= box.bottom;
  }

  /** @returns {number} Unsigned, like `#position`. */
  #liveTranslate() {
    const transform = getComputedStyle(this.track).transform;
    if (!transform || transform === 'none') return this.#position;

    const matrix = new DOMMatrixReadOnly(transform);
    const value = this.direction === 'vertical' ? matrix.m42 : matrix.m41;
    const sign = this.direction === 'horizontal' && isRTL() ? 1 : -1;

    return value * sign;
  }

  /** @returns {number} */
  get #loopSpan() {
    const total = this.#real.length;
    return (this.#positions[this.#clones + total] ?? 0) - (this.#positions[this.#clones] ?? 0);
  }

  /**
   * @param {number} position
   * @returns {number} The position, moved by whole sets if it had to be.
   */
  #loopFix(position) {
    const shift = this.#loopShift(position);
    if (!shift) return position;

    this.#pointer.start += shift;
    for (const sample of this.#pointer.samples) sample.p += shift;

    return position + shift;
  }

  /**
   * @param {number} position
   * @returns {number} The shift in px, 0 when none is needed.
   */
  #loopShift(position) {
    if (!this.#looping) return 0;

    const span = this.#loopSpan;
    const total = this.#real.length;
    const unit = span / total;
    if (!(span > 0)) return 0;

    let shift = 0;
    if (position < unit) shift = span;
    else if (position > this.#limit - unit) shift = -span;
    else if (this.#index < this.#clones) shift = span;
    else if (this.#index >= this.#clones + total) shift = -span;

    if (shift) this.#index = bound(this.#index + (shift > 0 ? total : -total), 0, this.#slides.length - 1);

    return shift;
  }

  /** @param {PointerEvent} event */
  #onPointerMove(event) {
    const pointer = this.#pointer;
    if (pointer.id === null || event.pointerId !== pointer.id) return;

    const vertical = this.direction === 'vertical';
    const along = vertical ? event.clientY - pointer.y : event.clientX - pointer.x;
    const across = vertical ? event.clientX - pointer.x : event.clientY - pointer.y;

    if (!pointer.decided) {
      if (Math.abs(along) < DRAG_THRESHOLD && Math.abs(across) < DRAG_THRESHOLD) return;

      if (Math.abs(across) > Math.abs(along)) {
        pointer.id = null;
        return;
      }

      pointer.decided = true;
      this.#dragging = true;
      this.#onInteract();
      clearTimeout(this.#settleTimer);
      this.track.setPointerCapture?.(event.pointerId);
      this.track.classList.add('is-dragging');

      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.start = this.#liveTranslate();
      pointer.start = this.#loopFix(pointer.start);
      this.#translate(pointer.start, { instant: true });

      this.#revealAhead(pointer.start);
      return;
    }

    const sign = !vertical && isRTL() ? -1 : 1;
    let position = pointer.start - along * sign;

    pointer.samples.push({ p: position, t: event.timeStamp });
    while (pointer.samples.length > 2 && event.timeStamp - pointer.samples[0].t > VELOCITY_WINDOW) {
      pointer.samples.shift();
    }

    if (this.#looping) {
      const fixed = this.#loopFix(position);
      if (fixed !== position) this.#revealAhead(fixed);
      position = fixed;
    } else if (position < 0) {
      position = 1 - (1 - position) ** RESISTANCE_RATIO;
    } else if (position > this.#limit) {
      position = this.#limit - 1 + (position - this.#limit + 1) ** RESISTANCE_RATIO;
    }

    this.#translate(position, { instant: true });

    if (Math.abs(position - this.#reach) > (this.#sizes[this.#index] ?? 0) / 2) this.#revealAhead(position);
  }

  /** @param {PointerEvent} event */
  #onPointerEnd(event) {
    const pointer = this.#pointer;
    if (pointer.id === null || event.pointerId !== pointer.id) return;

    pointer.id = null;
    if (!pointer.decided) {
      if (pointer.stopped) {
        this.#suppressClick = true;
        setTimeout(() => {
          this.#suppressClick = false;
        }, 0);
        this.#rest();
      }
      return;
    }

    this.#dragging = false;
    this.track.classList.remove('is-dragging');
    if (this.track.hasPointerCapture?.(event.pointerId)) this.track.releasePointerCapture(event.pointerId);

    this.#suppressClick = true;
    setTimeout(() => {
      this.#suppressClick = false;
    }, 0);

    if (this.#freeMode) {
      this.#releaseFree(event, pointer);
      return;
    }

    const position = this.#position;
    const travelled = position - pointer.start;

    if (event.type === 'pointercancel' || Math.abs(travelled) < EPSILON) {
      this.#goTo(this.#nearest(position));
      return;
    }

    const last = this.#looping ? this.#slides.length - 1 : this.#lastIndex;
    let stop = 0;
    for (let index = 0; index <= last; index += 1) {
      if (this.#positionFor(index) <= position + EPSILON) stop = index;
    }

    const next = Math.min(stop + this.#group, last);
    const gap = this.#positionFor(next) - this.#positionFor(stop);
    const ratio = gap > 0 ? (position - this.#positionFor(stop)) / gap : 0;
    const forward = travelled > 0;

    let target;
    if (event.timeStamp - pointer.time < SHORT_SWIPE_MS) {
      target = forward ? next : stop;
    } else if (forward) {
      target = ratio >= LONG_SWIPE_RATIO ? next : stop;
    } else {
      target = ratio > 1 - LONG_SWIPE_RATIO ? next : stop;
    }

    this.#goTo(target);
  }

  /**
   * @param {PointerEvent} event
   * @param {typeof this.#pointer} pointer
   */
  #releaseFree(event, pointer) {
    const free = /** @type {{ sticky: boolean }} */ (this.#freeMode);
    const position = this.#position;

    if (!this.#looping && (position < 0 || position > this.#limit)) {
      this.#goTo(position < 0 ? 0 : this.#lastIndex);
      return;
    }

    let velocity = 0;
    const samples = pointer.samples;
    const last = samples[samples.length - 1];
    if (event.type !== 'pointercancel' && last && event.timeStamp - last.t < VELOCITY_WINDOW) {
      const first = samples[0];
      const elapsed = last.t - first.t;
      if (elapsed > 0) velocity = (last.p - first.p) / elapsed;
    }
    if (Math.abs(velocity) < MIN_VELOCITY) velocity = 0;

    let target = position + (velocity * MOMENTUM_MS) / 2;
    let duration = MOMENTUM_MS;

    const clamped = bound(target, 0, this.#limit);
    if (clamped !== target) {
      target = clamped;
      duration = velocity ? Math.abs((2 * (target - position)) / velocity) : 0;
    }

    if (free.sticky) {
      const snapped = this.#positionFor(this.#nearest(target));
      if (velocity) {
        duration = bound(Math.abs((2 * (snapped - position)) / velocity), 300, MOMENTUM_MS);
        this.#glide(snapped, duration);
      } else {
        this.#goTo(this.#nearest(position));
      }
      return;
    }

    if (!velocity || duration < 16) {
      this.#rest();
      return;
    }

    this.#glide(target, duration);
  }

  /**
   * @param {number} target
   * @param {number} duration In ms.
   */
  #glide(target, duration) {
    const index = this.#nearest(target);
    const changed = index !== this.#index;
    this.#index = index;

    this.#gliding = duration > 0 && !prefersReducedMotion();
    this.#translate(target, { duration, easing: MOMENTUM_EASING });
    this.#revealAhead(target);
    this.#update({ changed });

    clearTimeout(this.#settleTimer);
    this.#settleTimer = setTimeout(() => {
      this.#gliding = false;
      this.#wrap();
    }, (this.#gliding ? duration : 0) + 50);
  }

  #rest() {
    const index = this.#nearest(this.#position);
    const changed = index !== this.#index;
    this.#index = index;
    this.#update({ changed });
    this.#wrap();
  }

  /** @param {WheelEvent} event */
  #onWheel(event) {
    if (!this.running || this.hasAttribute('data-locked') || event.ctrlKey) return;
    if (!this.#overTrack(event)) return;

    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.#viewport : 1;
    let delta = event.deltaX * unit;
    if (Math.abs(delta) <= Math.abs(event.deltaY * unit)) return;
    if (isRTL()) delta = -delta;

    const dir = delta > 0 ? 1 : -1;
    const fresh = event.timeStamp - this.#wheel.time > WHEEL_GESTURE_GAP || dir !== this.#wheel.dir;
    this.#wheel = { time: event.timeStamp, dir };

    if (this.#freeMode) {
      this.#wheelFree(event, delta, fresh);
      return;
    }

    const ends = !this.#looping && !this.#rewinding;
    const atEdge = dir > 0 ? this.#pageIndex >= this.#pageCount - 1 : this.#pageIndex <= 0;
    if (fresh && ends && atEdge) return;

    event.preventDefault();

    if (!fresh || Math.abs(delta) < 2) return;
    if (dir > 0) this.next();
    else this.previous();
  }

  /**
   * @param {WheelEvent} event
   * @param {number} delta
   * @param {boolean} fresh
   */
  #wheelFree(event, delta, fresh) {
    let position = this.#position;
    if (this.#gliding) {
      this.#gliding = false;
      clearTimeout(this.#settleTimer);
      position = this.#liveTranslate();
    }

    let next = position + delta;

    if (this.#looping) {
      const shift = this.#loopShift(next);
      next += shift;
    } else {
      const outward = (delta < 0 && position <= 0) || (delta > 0 && position >= this.#limit);
      if (outward && fresh) return;
      next = bound(next, 0, this.#limit);
    }

    event.preventDefault();
    this.#onInteract();

    this.#translate(next, { instant: true });
    this.#revealAhead(next);

    const index = this.#nearest(next);
    const changed = index !== this.#index;
    this.#index = index;
    this.#update({ changed });

    clearTimeout(this.#wheelTimer);
    this.#wheelTimer = setTimeout(() => {
      if (this.#freeMode?.sticky) this.#goTo(this.#nearest(this.#position));
      else this.#wrap();
    }, WHEEL_GESTURE_GAP);
  }

  /** @returns {{delay: number, disableOnInteraction: boolean}|null} */
  get #autoplay() {
    const authored = this.options.autoplay;
    if (!authored) return null;

    const delay = Number(typeof authored === 'object' ? authored.delay : authored);
    if (!Number.isFinite(delay) || delay <= 0) return null;

    return {
      delay,
      disableOnInteraction: typeof authored === 'object' ? authored.disableOnInteraction !== false : true
    };
  }

  #playAutoplay() {
    const autoplay = this.#autoplay;
    const pause = /** @type {HTMLElement|undefined} */ (this.refs.pause);

    const available = Boolean(autoplay) && !prefersReducedMotion();

    if (pause) pause.hidden = !available;
    if (!available) return;

    if (!this.running || this.#interacted || document.hidden || this.#offscreen) return;
    if (this.hasAttribute('data-locked')) return;

    clearTimeout(this.#autoplayTimer);
    this.#autoplayTimer = setTimeout(() => {
      this.#step(1);
      this.#playAutoplay();
    }, autoplay.delay);

    if (pause) {
      pause.setAttribute('aria-pressed', 'false');
      this.#runRing(autoplay.delay);
    }
  }

  #pauseAutoplay() {
    clearTimeout(this.#autoplayTimer);
    this.#autoplayTimer = undefined;

    const pause = /** @type {HTMLElement|undefined} */ (this.refs.pause);
    if (!pause || pause.hidden) return;

    pause.setAttribute('aria-pressed', 'true');
    this.#stopRing();
  }

  #toggleAutoplay() {
    if (this.#autoplayTimer === undefined) {
      this.#interacted = false;
      this.#playAutoplay();
    } else {
      this.#interacted = true;
      this.#pauseAutoplay();
    }
  }

  /** @param {number} delay */
  #runRing(delay) {
    const pause = /** @type {HTMLElement|undefined} */ (this.refs.pause);
    if (!pause) return;

    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);

    pause.style.setProperty('--carousel-autoplay-duration', '0ms');
    pause.style.setProperty('--carousel-autoplay-progress', '0');

    this.#frame = requestAnimationFrame(() => {
      this.#frame = undefined;
      pause.style.setProperty('--carousel-autoplay-duration', `${delay}ms`);
      pause.style.setProperty('--carousel-autoplay-progress', '1');
    });
  }

  #stopRing() {
    const pause = /** @type {HTMLElement|undefined} */ (this.refs.pause);
    if (!pause) return;

    if (this.#frame !== undefined) cancelAnimationFrame(this.#frame);
    this.#frame = undefined;

    pause.style.setProperty('--carousel-autoplay-duration', '0ms');
    pause.style.setProperty('--carousel-autoplay-progress', '1');
  }

  #onInteract() {
    const autoplay = this.#autoplay;
    if (!autoplay || !autoplay.disableOnInteraction || this.#interacted) return;

    this.#interacted = true;
    this.#pauseAutoplay();
  }

  #seedSlideVars() {
    if (this.style.getPropertyValue('--carousel-slides-mobile')) return;

    const options = this.options;
    const breakpoints = options.breakpoints || {};

    const mobile = Number(options.slidesPerView) || 1;
    const tablet = Number(breakpoints['750']?.slidesPerView) || mobile;
    const desktop = Number(breakpoints['990']?.slidesPerView) || tablet;

    this.style.setProperty('--carousel-slides-mobile', String(mobile));
    this.style.setProperty('--carousel-slides-tablet', String(tablet));
    this.style.setProperty('--carousel-slides-desktop', String(desktop));
  }
}

defineComponent('carousel-slider', CarouselSlider);

export default CarouselSlider;
