/** @module @theme/price-per-item */

import { BaseComponent, defineComponent } from '@theme/component';
import { EVENTS } from '@theme/events';
import { formatMoney, themeString } from '@theme/utilities';

/**
 * @typedef {Object} PriceBreak
 * @property {number} quantity The minimum quantity the price applies from.
 * @property {number} price Unit price in cents at that quantity.
 */

/**
 * @param {Element} element
 * @returns {Map<string, PriceBreak[]>} Keyed by variant id, ascending by quantity.
 */
function readTiers(element) {
  /** @type {Map<string, PriceBreak[]>} */
  const map = new Map();
  const script = element.querySelector('script[data-tiers]');

  if (!script?.textContent) return map;

  /** @type {Array<{ id: number|string, tiers: PriceBreak[] }>} */
  let parsed = [];

  try {
    parsed = JSON.parse(script.textContent);
  } catch {
    console.warn('[theme] Volume pricing tiers could not be parsed.');
    return map;
  }

  for (const entry of parsed) {
    if (!entry?.id || !Array.isArray(entry.tiers)) continue;

    const tiers = entry.tiers
      .map((tier) => ({ quantity: Number(tier.quantity), price: Number(tier.price) }))
      .filter((tier) => Number.isFinite(tier.quantity) && Number.isFinite(tier.price))
      .sort((a, b) => a.quantity - b.quantity);

    if (tiers.length) map.set(String(entry.id), tiers);
  }

  return map;
}

/**
 * @param {Object|null} state A cart object, as returned by Shopify.
 * @param {string|null} variantId
 * @returns {number}
 */
function cartQuantity(state, variantId) {
  if (!variantId || !Array.isArray(state?.items)) return 0;

  return state.items
    .filter((item) => String(item?.variant_id) === String(variantId))
    .reduce((total, item) => total + (Number(item?.quantity) || 0), 0);
}

/**
 * @param {PriceBreak[]} tiers Ascending by quantity.
 * @param {number} quantity
 * @returns {PriceBreak|null}
 */
function tierFor(tiers, quantity) {
  let match = null;

  for (const tier of tiers) {
    if (quantity < tier.quantity) break;
    match = tier;
  }

  return match;
}

/** @abstract */
class PriceBreakComponent extends BaseComponent {
  /** @type {Map<string, PriceBreak[]>} */
  #tiers = new Map();

  /** @type {string|null} */
  #variantId = null;

  #variantPrice = 0;

  #quantity = 1;

  /** @type {Object|null} */
  #cart = null;

  setup() {
    this.#tiers = readTiers(this);
    this.#variantId = this.dataset.variantId || null;
    this.#variantPrice = Number(this.dataset.variantPrice) || 0;
    this.#cart = globalThis.Theme?.cart ?? null;
    this.#quantity = this.#readQuantity();

    const root = this.root;

    this.on(root, EVENTS.VARIANT_CHANGE, (event) => this.#onVariant(event.detail?.variant));
    this.on(root, EVENTS.VARIANT_READY, (event) => this.#onVariant(event.detail?.variant));
    this.on(root, EVENTS.QUANTITY_CHANGE, this.#onQuantityEvent);

    this.on(document, EVENTS.CART_UPDATED, this.#onCart);
    this.on(document, EVENTS.CART_ITEM_ADDED, this.#onCart);
    this.on(document, EVENTS.CART_ITEM_REMOVED, this.#onCart);

    const input = this.#quantityInput();
    if (input) this.on(input, 'input', () => this.#setQuantity(Number(input.value)));

    this.render();
  }

  /** @returns {HTMLElement|Document} */
  get root() {
    return this.closest('[data-product-root]') || document;
  }

  /** @returns {PriceBreak[]} */
  get tiers() {
    if (!this.#variantId) return [];

    const own = this.#tiers.get(this.#variantId);
    if (own) return own;

    if (this.#tiers.size === 0) {
      const owner = this.root.querySelector?.('volume-pricing');
      if (owner && owner !== this) this.#tiers = readTiers(owner);
    }

    return this.#tiers.get(this.#variantId) ?? [];
  }

  /** @returns {number} */
  get effectiveQuantity() {
    return this.inCart + Math.max(0, this.#quantity);
  }

  /** @returns {number} */
  get inCart() {
    return cartQuantity(this.#cart, this.#variantId);
  }

  /** @returns {number} Unit price in cents at the quantity in play. */
  get unitPrice() {
    return tierFor(this.tiers, this.effectiveQuantity)?.price ?? this.#variantPrice;
  }

  /**
   * @param {number} price Unit price in cents.
   * @returns {string}
   */
  money(price) {
    return formatMoney(price, this.dataset.moneyFormat);
  }

  /**
   * @param {number} price Unit price in cents.
   * @returns {number}
   */
  savingPercent(price) {
    if (this.#variantPrice <= 0 || price >= this.#variantPrice) return 0;
    return Math.round(((this.#variantPrice - price) / this.#variantPrice) * 100);
  }

  render() {}

  /** @param {Object|null|undefined} variant */
  #onVariant(variant) {
    if (!variant?.id) return;

    this.#variantId = String(variant.id);
    if (Number.isFinite(Number(variant.price))) this.#variantPrice = Number(variant.price);

    this.dataset.variantId = this.#variantId;
    this.render();
  }

  /** @param {Event} event */
  #onQuantityEvent = (event) => {
    const detail = /** @type {CustomEvent} */ (event).detail;

    if (detail?.line != null || detail?.key) return;

    this.#setQuantity(Number(detail?.quantity));
  };

  /** @param {Event} event */
  #onCart = (event) => {
    const state = /** @type {CustomEvent} */ (event).detail?.cart;
    if (state) this.#cart = state;

    this.render();
  };

  /** @param {number} value */
  #setQuantity(value) {
    if (!Number.isFinite(value) || value < 0) return;
    if (value === this.#quantity) return;

    this.#quantity = value;
    this.render();
  }

  /** @returns {HTMLInputElement|null} */
  #quantityInput() {
    const input = this.root.querySelector?.('product-form [name="quantity"]');
    return input instanceof HTMLInputElement ? input : null;
  }

  /** @returns {number} */
  #readQuantity() {
    const value = Number(this.#quantityInput()?.value);
    return Number.isFinite(value) && value > 0 ? value : 1;
  }
}

export class VolumePricing extends PriceBreakComponent {
  static requiredRefs = ['list'];

  #expanded = false;

  setup() {
    super.setup();

    if (this.refs.toggle instanceof HTMLButtonElement) {
      this.on(this.refs.toggle, 'click', () => {
        this.#expanded = !this.#expanded;
        this.render();
      });
    }
  }

  /** @returns {number} Rows shown before the toggle hides the rest. 0 means all. */
  get limit() {
    const value = Number(this.dataset.visibleTiers);
    return Number.isFinite(value) && value > 0 ? value : 0;
  }

  render() {
    const tiers = this.tiers;
    const list = this.refs.list;

    if (!(list instanceof HTMLElement)) return;

    this.hidden = tiers.length === 0;
    if (this.hidden) return;

    const active = tierFor(tiers, this.effectiveQuantity);
    const limit = this.#expanded ? 0 : this.limit;

    list.replaceChildren(
      ...tiers.map((tier, index) => this.#row(tier, tier === active, limit > 0 && index >= limit))
    );

    this.#renderToggle(tiers.length, limit);
  }

  /**
   * @param {PriceBreak} tier
   * @param {boolean} active
   * @param {boolean} hidden
   * @returns {HTMLLIElement}
   */
  #row(tier, active, hidden) {
    const row = document.createElement('li');
    row.className = 'volume-pricing__tier';
    row.dataset.quantity = String(tier.quantity);
    row.toggleAttribute('data-active', active);
    row.toggleAttribute('hidden', hidden);

    const quantity = document.createElement('span');
    quantity.className = 'volume-pricing__tier-quantity';
    quantity.textContent = themeString('volumeMinimum', `${tier.quantity}+`, {
      quantity: tier.quantity
    });

    const price = document.createElement('span');
    price.className = 'volume-pricing__tier-price';
    price.textContent = themeString('volumeEach', this.money(tier.price), {
      price: this.money(tier.price)
    });

    row.append(quantity, price);

    const percent = this.savingPercent(tier.price);

    if (percent > 0) {
      const saving = document.createElement('span');
      saving.className = 'volume-pricing__tier-saving';
      saving.textContent = themeString('volumeSavePercent', `-${percent}%`, { percent });
      row.append(saving);
    }

    return row;
  }

  /**
   * @param {number} total
   * @param {number} limit
   */
  #renderToggle(total, limit) {
    const toggle = this.refs.toggle;
    if (!(toggle instanceof HTMLButtonElement)) return;

    const needed = this.limit > 0 && total > this.limit;

    toggle.hidden = !needed;
    if (!needed) return;

    toggle.textContent = this.#expanded
      ? themeString('volumeShowLess', 'Show less')
      : themeString('volumeShowMore', `Show all ${total}`, { count: total });

    toggle.setAttribute('aria-expanded', String(limit === 0));
  }
}

defineComponent('volume-pricing', VolumePricing);

export class PricePerItem extends PriceBreakComponent {
  static requiredRefs = ['amount'];

  render() {
    const tiers = this.tiers;

    this.hidden = tiers.length === 0;
    if (this.hidden) return;

    const price = this.unitPrice;

    this.refs.amount.textContent = themeString('volumeEach', this.money(price), {
      price: this.money(price)
    });

    const saving = this.refs.saving;
    if (!(saving instanceof HTMLElement)) return;

    const percent = this.savingPercent(price);

    saving.textContent = percent > 0 ? themeString('volumeSavePercent', `-${percent}%`, { percent }) : '';
    saving.hidden = percent === 0;
  }
}

defineComponent('price-per-item', PricePerItem);

export class VariantCartQty extends PriceBreakComponent {
  static requiredRefs = ['label'];

  render() {
    const quantity = this.inCart;

    this.hidden = quantity === 0;
    if (this.hidden) return;

    this.refs.label.textContent = themeString('volumeInCart', `${quantity} in your cart`, {
      count: quantity
    });
  }
}

defineComponent('variant-cart-qty', VariantCartQty);
