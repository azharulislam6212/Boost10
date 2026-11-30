/** @module @theme/component */

import { EDITOR_EVENTS } from '@theme/events';

/**
 * @param {string} tagName Must contain a hyphen and carry no vendor prefix.
 * @param {CustomElementConstructor} ElementClass
 * @returns {CustomElementConstructor} The registered class, existing or new.
 * @example
 * export class CartDrawer extends BaseComponent {}
 * defineComponent('cart-drawer', CartDrawer);
 */
export function defineComponent(tagName, ElementClass) {
  const existing = customElements.get(tagName);
  if (existing) return existing;

  customElements.define(tagName, ElementClass);
  return ElementClass;
}

/** @extends HTMLElement */
export class BaseComponent extends HTMLElement {
  /** @type {string[]} */
  static observedAttributes = [];

  /** @type {string[]} */
  static requiredRefs = [];

  /** @type {boolean} */
  static refBoundary = true;

  /** @type {AbortController|null} */
  #controller = null;

  /** @type {boolean} */
  #connected = false;

  /** @type {Record<string, HTMLElement|HTMLElement[]>} */
  refs = {};

  connectedCallback() {
    if (this.#connected) return;
    this.#connected = true;

    this.#controller = new AbortController();
    this.refs = this.#collectRefs();

    if (!this.#validateRefs()) return;

    this.#bindEditorHooks();

    try {
      this.setup?.();
    } catch (error) {
      console.error(`[theme] ${this.tagName.toLowerCase()} failed to initialise.`, error);
    }
  }

  disconnectedCallback() {
    this.#connected = false;

    this.#controller?.abort();
    this.#controller = null;

    try {
      this.teardown?.();
    } catch (error) {
      console.error(`[theme] ${this.tagName.toLowerCase()} failed to tear down.`, error);
    }
  }

  /**
   * @param {string} name
   * @param {string|null} oldValue
   * @param {string|null} newValue
   */
  attributeChangedCallback(name, oldValue, newValue) {
    if (oldValue === newValue) return;
    this.attributeChanged?.(name, oldValue, newValue);
  }

  /** @returns {AbortSignal|undefined} */
  get signal() {
    return this.#controller?.signal;
  }

  /**
   * @param {EventTarget} target
   * @param {string} type
   * @param {EventListenerOrEventListenerObject} handler
   * @param {AddEventListenerOptions} [options]
   */
  on(target, type, handler, options = {}) {
    if (!this.#controller) return;
    target.addEventListener(type, handler, { ...options, signal: this.#controller.signal });
  }

  /**
   * @param {string} type
   * @param {string} selector
   * @param {(event: Event, target: HTMLElement) => void} handler
   * @param {AddEventListenerOptions} [options]
   */
  delegate(type, selector, handler, options = {}) {
    this.on(
      this,
      type,
      (event) => {
        const match = /** @type {HTMLElement|null} */ (event.target)?.closest?.(selector);
        if (match && this.contains(match)) handler(event, match);
      },
      options
    );
  }

  /**
   * @param {string} type Use a constant from `@theme/events`, never a literal.
   * @param {Object} [detail={}] Plain, serialisable payload.
   * @param {Object} [options]
   * @param {boolean} [options.bubbles=true]
   * @param {boolean} [options.composed=true]
   * @param {boolean} [options.cancelable=false]
   * @returns {CustomEvent} The dispatched event, so callers can read `defaultPrevented`.
   */
  dispatch(type, detail = {}, { bubbles = true, composed = true, cancelable = false } = {}) {
    const event = new CustomEvent(type, { detail, bubbles, composed, cancelable });
    this.dispatchEvent(event);
    return event;
  }

  /**
   * @param {string} html Full document HTML, usually a Section Rendering API response.
   * @param {string} [selector] Defaults to this element's own tag name.
   * @returns {Promise<boolean>} Whether a matching node was found and applied.
   */
  async updateFrom(html, selector = this.tagName.toLowerCase()) {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const next = parsed.querySelector(selector);

    if (!next) {
      console.warn(`[theme] updateFrom found no "${selector}" in the response.`);
      return false;
    }

    const { morph } = await import('@theme/morph');
    morph(this, next);
    this.refreshRefs();

    return true;
  }

  refreshRefs() {
    this.refs = this.#collectRefs();
  }

  /** @param {boolean} isLoading */
  setLoading(isLoading) {
    this.toggleAttribute('data-loading', isLoading);
    this.setAttribute('aria-busy', String(isLoading));
  }

  /** @returns {string|null} */
  get sectionId() {
    return this.closest('[data-section-id]')?.getAttribute('data-section-id') ?? null;
  }

  /**
   * @param {Element} node
   * @returns {boolean}
   */
  #ownsRef(node) {
    let parent = node.parentElement;

    while (parent && parent !== this) {
      const tag = parent.tagName.toLowerCase();

      if (tag.includes('-')) {
        const constructor = /** @type {typeof BaseComponent|undefined} */ (customElements.get(tag));
        if (constructor && constructor.refBoundary !== false) return false;
      }

      parent = parent.parentElement;
    }

    return true;
  }

  /** @returns {Record<string, HTMLElement|HTMLElement[]>} */
  #collectRefs() {
    /** @type {Record<string, HTMLElement|HTMLElement[]>} */
    const refs = {};
    const root = this.shadowRoot ?? this;

    for (const node of root.querySelectorAll('[data-ref]')) {
      if (!this.shadowRoot && !this.#ownsRef(node)) continue;

      const attribute = node.getAttribute('data-ref');
      if (!attribute) continue;

      for (const name of attribute.split(/\s+/).filter(Boolean)) {
        const existing = refs[name];

        if (existing === undefined) {
          refs[name] = /** @type {HTMLElement} */ (node);
        } else if (Array.isArray(existing)) {
          existing.push(/** @type {HTMLElement} */ (node));
        } else {
          refs[name] = [existing, /** @type {HTMLElement} */ (node)];
        }
      }
    }

    return refs;
  }

  /** @returns {boolean} */
  #validateRefs() {
    const required = /** @type {typeof BaseComponent} */ (this.constructor).requiredRefs;
    if (!required?.length) return true;

    const missing = required.filter((name) => !this.refs[name]);

    if (missing.length > 0) {
      console.warn(
        `[theme] <${this.tagName.toLowerCase()}> is missing required refs: ${missing.join(', ')}. Component disabled.`
      );
      return false;
    }

    return true;
  }

  #bindEditorHooks() {
    const proto = BaseComponent.prototype;

    /** @type {Array<[string, string]>} */
    const hooks = [
      [EDITOR_EVENTS.SECTION_LOAD, 'sectionLoaded'],
      [EDITOR_EVENTS.SECTION_UNLOAD, 'sectionUnloaded'],
      [EDITOR_EVENTS.SECTION_SELECT, 'sectionSelected'],
      [EDITOR_EVENTS.SECTION_DESELECT, 'sectionDeselected'],
      [EDITOR_EVENTS.SECTION_REORDER, 'sectionReordered'],
      [EDITOR_EVENTS.BLOCK_SELECT, 'blockSelected'],
      [EDITOR_EVENTS.BLOCK_DESELECT, 'blockDeselected']
    ];

    for (const [eventName, methodName] of hooks) {
      const method = /** @type {any} */ (this)[methodName];
      if (typeof method !== 'function' || method === /** @type {any} */ (proto)[methodName]) continue;

      this.on(document, eventName, (event) => {
        const target = /** @type {CustomEvent} */ (event).target;
        if (target instanceof Node && !target.contains(this) && !this.contains(target)) return;
        method.call(this, event);
      });
    }
  }

  /** @param {CustomEvent} _event */
  sectionLoaded(_event) {}

  /** @param {CustomEvent} _event */
  sectionUnloaded(_event) {}

  /** @param {CustomEvent} _event */
  sectionSelected(_event) {}

  /** @param {CustomEvent} _event */
  sectionDeselected(_event) {}

  /** @param {CustomEvent} _event */
  sectionReordered(_event) {}

  /** @param {CustomEvent} _event */
  blockSelected(_event) {}

  /** @param {CustomEvent} _event */
  blockDeselected(_event) {}
}

export default BaseComponent;
