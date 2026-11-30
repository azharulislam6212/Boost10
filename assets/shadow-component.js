/** @module @theme/shadow-component */

import { BaseComponent } from '@theme/component';

/** @type {WeakMap<typeof ShadowComponent, CSSStyleSheet>} */
const styleSheetCache = new WeakMap();

/** @extends BaseComponent */
export class ShadowComponent extends BaseComponent {
  /** @type {string} */
  static css = '';

  /** @type {string} */
  static template = '';

  /** @type {ShadowRootMode} */
  static shadowMode = 'open';

  constructor() {
    super();

    const ElementClass = /** @type {typeof ShadowComponent} */ (this.constructor);

    this.attachShadow({ mode: ElementClass.shadowMode });

    if (ElementClass.template) this.shadowRoot.innerHTML = ElementClass.template;

    const sheet = ShadowComponent.#sheetFor(ElementClass);
    if (sheet) this.shadowRoot.adoptedStyleSheets = [sheet];
  }

  /**
   * @param {typeof ShadowComponent} ElementClass
   * @returns {CSSStyleSheet|null}
   */
  static #sheetFor(ElementClass) {
    if (!ElementClass.css) return null;

    const cached = styleSheetCache.get(ElementClass);
    if (cached) return cached;

    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(ElementClass.css);
      styleSheetCache.set(ElementClass, sheet);
      return sheet;
    } catch (error) {
      console.warn(`[theme] Could not build a stylesheet for <${ElementClass.name}>.`, error);
      return null;
    }
  }

  /**
   * @param {string} selector
   * @returns {HTMLElement|null}
   */
  $(selector) {
    return this.shadowRoot?.querySelector(selector) ?? null;
  }

  /**
   * @param {string} selector
   * @returns {HTMLElement[]}
   */
  $$(selector) {
    return Array.from(this.shadowRoot?.querySelectorAll(selector) ?? []);
  }

  /**
   * @param {string} [name] Slot name. Omit for the default slot.
   * @returns {Element[]}
   */
  assignedTo(name) {
    const selector = name ? `slot[name="${name}"]` : 'slot:not([name])';
    const slot = /** @type {HTMLSlotElement|null} */ (this.$(selector));
    return slot ? slot.assignedElements({ flatten: true }) : [];
  }

  /** @param {string} html */
  render(html) {
    if (!this.shadowRoot) return;
    this.shadowRoot.innerHTML = html;
    this.refreshRefs();
  }
}

export default ShadowComponent;
