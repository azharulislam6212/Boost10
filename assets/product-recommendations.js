/** @module @theme/product-recommendations */

import { BaseComponent, defineComponent } from '@theme/component';
import { getRoute, whenIdle, themeString } from '@theme/utilities';
import { morph } from '@theme/morph';

class RecommendationsBase extends BaseComponent {
  /** @type {AbortController|null} */
  #request = null;

  /** @type {IntersectionObserver|null} */
  #observer = null;

  #loadedFor = null;

  setup() {
    if (!this.dataset.productId) {
      this.remove();
      return;
    }

    if (this.#loadedFor === this.dataset.productId) return;

    if (!('IntersectionObserver' in window)) {
      whenIdle(() => this.load());
      return;
    }

    this.#observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.#observer?.disconnect();
        this.#observer = null;
        this.load();
      },
      { rootMargin: '400px' }
    );

    this.#observer.observe(this);
  }

  teardown() {
    this.#request?.abort();
    this.#request = null;
    this.#observer?.disconnect();
    this.#observer = null;
  }

  /** @returns {'related'|'complementary'} */
  get intent() {
    return 'related';
  }

  /** @returns {number} */
  get limit() {
    const value = Number(this.dataset.limit);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 10) : 4;
  }

  /**
   * @param {string|number} productId
   * @returns {Promise<boolean>}
   */
  update(productId) {
    this.dataset.productId = String(productId);
    this.#loadedFor = null;
    this.removeAttribute('data-loaded');
    return this.load();
  }

  /** @returns {Promise<boolean>} True when products were rendered. */
  async load() {
    const productId = this.dataset.productId;
    if (!productId) return false;

    this.#request?.abort();
    this.#request = new AbortController();

    const params = new URLSearchParams({
      product_id: productId,
      limit: String(this.limit),
      intent: this.intent
    });

    if (this.dataset.sectionId) params.set('section_id', this.dataset.sectionId);

    this.setLoading(true);

    try {
      const response = await fetch(`${getRoute('productRecommendations')}?${params}`, {
        signal: this.#request.signal,
        headers: { Accept: 'text/html' }
      });

      if (!response.ok) throw new Error(`Request failed with ${response.status}`);

      const html = await response.text();
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const next =
        parsed.querySelector('[data-recommendations-content]') ||
        parsed.querySelector(`${this.tagName.toLowerCase()} [data-ref="content"]`);

      if (!next || next.querySelectorAll('[data-product-id]').length === 0) {
        this.remove();
        return false;
      }

      const target = this.refs.content instanceof HTMLElement ? this.refs.content : this;
      morph(target, next, { childrenOnly: true });

      this.#loadedFor = productId;
      this.setAttribute('data-loaded', '');
      this.removeAttribute('hidden');

      this.querySelector('[data-recommendations-heading]')?.removeAttribute('hidden');

      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;

      console.warn('[theme] Recommendations could not be loaded.', error);
      this.remove();
      return false;
    } finally {
      this.setLoading(false);
      this.#request = null;
    }
  }
}

export class ProductRecommendations extends RecommendationsBase {}

defineComponent('product-recommendations', ProductRecommendations);

export class ComplementaryProducts extends RecommendationsBase {
  get intent() {
    return 'complementary';
  }

  /** @returns {number} */
  get limit() {
    const value = Number(this.dataset.limit);
    return Number.isFinite(value) && value > 0 ? Math.min(value, 10) : 3;
  }
}

defineComponent('complementary-products', ComplementaryProducts);

export default { ProductRecommendations, ComplementaryProducts };
