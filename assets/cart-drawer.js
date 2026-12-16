/** @module @theme/cart-drawer */

import { DrawerComponent, Overlay } from '@theme/dialog';
import { BaseComponent, defineComponent } from '@theme/component';
import { EVENTS, cartUpdatedDetail, cartErrorDetail } from '@theme/events';
import { CartError, announce, announceUrgent, fetchConfig, formatMoney, getRoute, parseResponse, themeString } from '@theme/utilities';
import { applySections, clearSectionCache } from '@theme/section-renderer';

/**
 * @param {string} name
 * @returns {string} The rendered id, or `name` unchanged when nothing matches.
 */
function resolveSectionId(name) {
  const id = String(name || '').trim();
  if (!id) return '';

  if (document.getElementById(`shopify-section-${id}`)) return id;

  const grouped = document.querySelector(`[id^="shopify-section-"][id$="__${id}"]`);
  return grouped ? grouped.id.slice('shopify-section-'.length) : id;
}

/**
 * @param {string} id
 * @returns {boolean}
 */
function isSectionOnPage(id) {
  return Boolean(
    document.getElementById(`shopify-section-${id}`) || document.querySelector(`[data-section-id="${id}"]`)
  );
}

const CART_WRITE = /\/cart\/(add|change|update|clear)(\.js)?(\?|$)/;

/**
 * @param {Object|null} state
 * @returns {string}
 */
function cartSignature(state) {
  if (!state) return '';
  const lines = (state.items || []).map((item) => `${item.key}:${item.quantity}`).join(',');
  return `${state.item_count}|${state.total_price}|${lines}`;
}

/**
 * The page the cart's sections are rendered against, made unique so Shopify's
 * page cache can never answer with a drawer drawn for an older cart.
 * @returns {string}
 */
function freshSectionsUrl() {
  return `${window.location.pathname}?cart_ts=${Date.now()}`;
}

/** @returns {string} The cart drawer's own section id, as the page renders it. */
function drawerSectionId() {
  const wrapper = document.querySelector('cart-drawer')?.closest('.shopify-section');
  return wrapper?.id ? wrapper.id.replace(/^shopify-section-/, '') : '';
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function parseCodes(value) {
  return [
    ...new Set(
      String(value || '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
    )
  ];
}

/**
 * @param {string[]} codes
 * @returns {string}
 */
function discountUrl(codes) {
  const root = String(globalThis.Theme?.routes?.root || '/').replace(/\/+$/, '');
  const path = `${root}/discount/${codes.map(encodeURIComponent).join(',')}`;

  return `${path}?redirect=${encodeURIComponent(getRoute('cart', { json: true }))}`;
}

/**
 * @param {Object} state A cart, as returned by Shopify.
 * @param {string} code
 * @returns {boolean}
 */
export function cartHasDiscount(state, code) {
  const wanted = code.toUpperCase();

  const titles = [
    ...(state?.discount_codes || []).map((entry) => entry?.code),
    ...(state?.cart_level_discount_applications || []).map((entry) => entry?.title),
    ...(state?.discount_applications || []).map((entry) => entry?.title),
    ...(state?.items || []).flatMap((item) => [
      ...(item?.discounts || []).map((entry) => entry?.title),
      ...(item?.line_level_discount_allocations || []).map(
        (entry) => entry?.discount_application?.title
      )
    ])
  ];

  return titles.some((title) => String(title || '').toUpperCase() === wanted);
}

export const cart = {
  /** @type {Object|null} Last known cart object. */
  state: null,

  /** @type {AbortController|null} */
  /** @type {Promise<unknown>} Cart requests, in the order they were made. */
  _queue: Promise.resolve(),

  /** @type {number} */
  _pending: 0,

  /** @type {number} Bumped by every cart write, so an older re-render never lands on top of a newer one. */
  _version: 0,

  /** @type {number[]} When this module's own cart writes started, to tell them apart from an app's. */
  _ownStarts: [],

  /** @type {boolean} */
  _watching: false,

  /** @type {Map<string, number>} */
  _sections: new Map(),

  /** @param {string} sectionId */
  registerSection(sectionId) {
    const id = resolveSectionId(sectionId);
    if (!id) return;

    this._sections.set(id, (this._sections.get(id) ?? 0) + 1);
  },

  /** @param {string} sectionId */
  unregisterSection(sectionId) {
    const id = resolveSectionId(sectionId);
    const count = this._sections.get(id);
    if (!count) return;

    if (count > 1) this._sections.set(id, count - 1);
    else this._sections.delete(id);
  },

  /** @returns {string[]} */
  get sections() {
    const ids = new Set(this._sections.keys());
    const drawer = drawerSectionId();
    if (drawer) ids.add(drawer);
    return Array.from(ids);
  },

  /**
   * Re-renders the drawer when the cart on the server no longer matches it:
   * another tab, a restored page, or an app that wrote to the cart itself.
   * @returns {Promise<void>}
   */
  async sync() {
    try {
      const response = await fetch(getRoute('cart', { json: true }), {
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      });
      const latest = await parseResponse(response, { ErrorClass: CartError });
      if (cartSignature(latest) !== cartSignature(this.state) || this.drawerCount !== latest.item_count) {
        await this.refresh();
      } else {
        this.state = latest;
      }
    } catch (error) {
      console.warn('[theme] Could not check the cart.', error);
    }
  },

  /** @returns {number|null} The item count the drawer markup was rendered with. */
  get drawerCount() {
    const value = document.querySelector('cart-drawer')?.getAttribute('data-item-count');
    return value === null || value === undefined ? null : Number(value);
  },

  watchExternalWrites() {
    if (this._watching || !('PerformanceObserver' in window)) return;
    this._watching = true;

    let timer = 0;
    try {
      new PerformanceObserver((list) => {
        const wrote = list
          .getEntries()
          .some(
            (entry) =>
              CART_WRITE.test(entry.name) &&
              ['fetch', 'xmlhttprequest'].includes(entry.initiatorType) &&
              !this._ownStarts.some((start) => Math.abs(entry.startTime - start) < 25)
          );
        if (!wrote || this._pending > 0) return;

        clearTimeout(timer);
        timer = window.setTimeout(() => this.refresh().catch(() => {}), 150);
      }).observe({ type: 'resource' });
    } catch {
      this._watching = false;
    }
  },

  /**
   * @returns {Element} Where cart events are dispatched from: the drawer when
   *   one exists, otherwise the document body, so listeners work either way.
   */
  get host() {
    return document.querySelector('cart-drawer') || document.body;
  },

  /**
   * @param {Object|Object[]} items A line item, or several.
   * @param {Object} [options]
   * @param {boolean} [options.open=true] Open the drawer afterwards.
   * @returns {Promise<Object>} The Shopify add response.
   * @throws {CartError}
   */
  async addItem(items, { open = true } = {}) {
    const lines = Array.isArray(items) ? items : [items];

    const data = await this._post(getRoute('cartAdd', { json: true }), {
      items: lines,
      sections: this.sections,
      sections_url: freshSectionsUrl()
    });

    try {
      await this.refresh({ sections: data.sections });
    } catch (error) {
      console.error('[theme] The cart was updated but the drawer could not be refreshed.', error);
      this._dispatch(EVENTS.CART_ERROR, cartErrorDetail(themeString('cartError', ''), { code: 'refresh' }));
    }

    const added = data.items?.[0] || data;
    this._dispatch(EVENTS.CART_ITEM_ADDED, cartUpdatedDetail(this.state, 'add', added));
    announce(themeString('itemAdded', ''));

    if (open) this._reveal(added);

    return data;
  },

  /**
   * @param {Object} options
   * @param {string} [options.key] Line item key.
   * @param {number} [options.line] One-based line index.
   * @param {number} options.quantity
   * @returns {Promise<Object>} The updated cart.
   */
  async changeItem({ key, line, quantity }) {
    const payload = { quantity, sections: this.sections, sections_url: freshSectionsUrl() };

    if (key) {
      payload.id = key;
    } else {
      payload.line = line;
    }

    const previousCount = this.state?.item_count ?? 0;
    const data = await this._post(getRoute('cartChange', { json: true }), payload);

    this.state = data;
    this._applySections(data.sections);
    const version = this._version;

    const removed = quantity === 0;
    this._dispatch(
      removed ? EVENTS.CART_ITEM_REMOVED : EVENTS.CART_ITEM_CHANGED,
      cartUpdatedDetail(data, removed ? 'remove' : 'change')
    );
    this._dispatch(EVENTS.CART_UPDATED, cartUpdatedDetail(data, 'change'));

    announce(themeString(removed ? 'itemRemoved' : 'cartUpdated', ''));

    if (previousCount > 0 && data.item_count === 0) await this.refresh();
    else await this._verifyDrawer(version);

    return data;
  },

  /**
   * @param {Object} options
   * @param {string} options.key Existing line key.
   * @param {number} options.id New variant id.
   * @param {number} [options.quantity]
   * @param {Object} [options.properties]
   * @param {number|null} [options.selling_plan]
   * @returns {Promise<Object>}
   */
  async changeVariant({ key, id, quantity = 1, properties = {}, selling_plan = null }) {
    const line = { id, quantity, properties };
    if (selling_plan) line.selling_plan = selling_plan;

    await this._post(getRoute('cartAdd', { json: true }), { items: [line] });
    return this.changeItem({ key, quantity: 0 });
  },

  /**
   * @param {Object} options
   * @param {string} [options.key]
   * @param {number} [options.line]
   * @returns {Promise<Object>}
   */
  removeItem({ key, line }) {
    return this.changeItem({ key, line, quantity: 0 });
  },

  /**
   * @param {string} note
   * @returns {Promise<Object>}
   */
  async updateNote(note) {
    const data = await this._post(getRoute('cartUpdate', { json: true }), { note });

    this.state = data;
    this._dispatch(EVENTS.CART_NOTE_UPDATED, cartUpdatedDetail(data, 'note'));

    return data;
  },

  /**
   * @param {Object} attributes
   * @returns {Promise<Object>}
   */
  async updateAttributes(attributes) {
    const data = await this._post(getRoute('cartUpdate', { json: true }), {
      attributes,
      sections: this.sections,
      sections_url: freshSectionsUrl()
    });

    this.state = data;
    this._applySections(data.sections);
    this._dispatch(EVENTS.CART_UPDATED, cartUpdatedDetail(data, 'attributes'));

    return data;
  },

  /**
   * @param {string} code One code, or several separated by commas.
   * @returns {Promise<Object>} The cart, after Shopify has priced it.
   */
  async applyDiscount(code) {
    const codes = parseCodes(code);
    if (codes.length === 0) return this.state;

    try {
      await fetch(discountUrl(codes), { headers: { Accept: 'application/json' } });
    } catch (error) {
      console.warn(`[theme] Could not hand ${codes.join(', ')} to Shopify.`, error);
    }

    const data = await this.updateAttributes({ discount_code: codes.join(',') });
    const applied = codes.filter((entry) => cartHasDiscount(data, entry));

    this._dispatch(EVENTS.CART_DISCOUNT, { code: codes.join(','), codes, applied, cart: data });

    if (applied.length > 0) announce(themeString('discountApplied', ''));

    return data;
  },

  /** @returns {Promise<Object>} */
  async removeDiscount() {
    const data = await this.updateAttributes({ discount_code: '' });
    this._dispatch(EVENTS.CART_DISCOUNT, { code: null, codes: [], applied: [], cart: data });
    return data;
  },

  /** @returns {string} Checkout URL, carrying the stored discount code. */
  get checkoutUrl() {
    const base = getRoute('cart') + '/checkout';
    const code = this.state?.attributes?.discount_code;
    return code ? `${base}?discount=${encodeURIComponent(code)}` : base;
  },

  /**
   * @param {Object} [options]
   * @param {Object} [options.sections] Already-rendered sections to apply instead of fetching.
   * @returns {Promise<Object>}
   */
  async refresh({ sections } = {}) {
    const wanted = this.sections;
    const version = this._version;

    const applied = sections ? this._applySections(sections) : [];

    const missing = wanted.filter((id) => !applied.includes(id) && isSectionOnPage(id));

    if (missing.length > 0) {
      try {
        const { fetchSections } = await import('@theme/section-renderer');
        const rendered = await fetchSections(missing, { cache: false, params: { cart_ts: String(Date.now()) } });
        if (version === this._version) this._applySections(rendered);
      } catch (error) {
        console.warn(`[theme] Could not re-render ${missing.join(', ')}.`, error);
      }
    }

    const response = await fetch(getRoute('cart', { json: true }), {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });

    this.state = await parseResponse(response, { ErrorClass: CartError });
    this._dispatch(EVENTS.CART_UPDATED, cartUpdatedDetail(this.state, 'refresh'));

    await this._verifyDrawer(version);

    return this.state;
  },

  /**
   * When the drawer still shows a different item count than the cart, takes
   * the drawer and the other cart sections from a fresh copy of this page,
   * the same markup a reload would give.
   * @param {number} version
   * @returns {Promise<void>}
   */
  async _verifyDrawer(version) {
    const expected = this.state?.item_count;
    const shown = this.drawerCount;
    if (expected === undefined || shown === null || shown === expected) return;

    try {
      const url = new URL(window.location.href);
      url.searchParams.set('cart_ts', String(Date.now()));
      const response = await fetch(url.toString(), { cache: 'no-store', headers: { Accept: 'text/html' } });
      if (!response.ok || version !== this._version) return;

      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const rendered = {};
      for (const id of this.sections) {
        const wrapper = page.getElementById(`shopify-section-${id}`);
        if (wrapper) rendered[id] = wrapper.outerHTML;
      }

      if (version === this._version) this._applySections(rendered);
    } catch (error) {
      console.warn('[theme] Could not bring the cart drawer up to date.', error);
    }
  },

  /** @returns {number} */
  get itemCount() {
    return this.state?.item_count ?? 0;
  },

  /**
   * @param {string} url
   * @param {Object} body
   * @returns {Promise<Object>}
   */
  _post(url, body) {
    const run = () => this._send(url, body);
    const next = this._queue.then(run, run);
    this._queue = next.catch(() => {});
    return next;
  },

  /**
   * @param {string} url
   * @param {Object} body
   * @returns {Promise<Object>}
   */
  async _send(url, body) {
    this._pending += 1;
    this._dispatch(EVENTS.CART_LOADING, { loading: true });
    document.documentElement.setAttribute('data-cart-loading', '');

    this._version += 1;
    const now = performance.now();
    this._ownStarts = this._ownStarts.filter((start) => now - start < 30000);
    this._ownStarts.push(now);

    try {
      let response;
      try {
        response = await fetch(url, fetchConfig('json', { body }));
      } catch {
        throw new CartError(themeString('cartError', ''), { status: 0 });
      }

      const data = await parseResponse(response, {
        ErrorClass: CartError,
        fallbackMessage: themeString('cartError', '')
      });

      clearSectionCache();

      return data;
    } catch (error) {
      const message = (error instanceof CartError && error.status >= 400 && error.status < 500 && error.message) ||
        themeString('cartError', '');
      if (error instanceof CartError) error.message = message;

      this._dispatch(EVENTS.CART_ERROR, cartErrorDetail(message, { status: error?.status }));

      throw error;
    } finally {
      this._pending -= 1;
      if (this._pending === 0) {
        document.documentElement.removeAttribute('data-cart-loading');
        this._dispatch(EVENTS.CART_LOADING, { loading: false });
      }
    }
  },

  /**
   * @param {Object} sections
   * @returns {string[]} The ids that were placed on the page.
   */
  _applySections(sections) {
    if (!sections) return [];
    try {
      return applySections(sections);
    } catch (error) {
      console.error('[theme] Could not apply the cart sections.', error);
      return [];
    }
  },

  /**
   * @param {string} type
   * @param {Object} detail
   */
  _dispatch(type, detail) {
    this.host.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  },

  /** @param {Object} added */
  async _reveal(added) {
    const behaviour = window.Theme?.settings?.cartType || 'drawer';

    if (behaviour === 'page') {
      window.location.href = getRoute('cart');
      return;
    }

    const drawer = document.querySelector('cart-drawer');

    const covering = [...document.querySelectorAll('[data-state="open"], [data-state="opening"]')].filter(
      (overlay) => overlay !== drawer && overlay instanceof Overlay && overlay.overlayType !== 'cart'
    );
    await Promise.all(covering.map((overlay) => overlay.close()));

    if (!drawer?.open) {
      window.location.href = getRoute('cart');
      return;
    }

    drawer.open();
    void added;
  }
};

export class CartDrawer extends DrawerComponent {
  get overlayType() {
    return 'cart';
  }

  setup() {
    super.setup();

    for (const id of (this.dataset.sections || '').split(',')) cart.registerSection(id.trim());

    cart.state = window.Theme?.cart ?? cart.state;

    this.on(document, 'submit', this.#onQuickAdd);

    cart.watchExternalWrites();

    this.on(window, 'pageshow', (event) => {
      if (event.persisted) cart.sync();
    });

    this.on(document, 'visibilitychange', () => {
      if (document.visibilityState === 'visible') cart.sync();
    });
  }

  /**
   * @param {HTMLElement} [trigger]
   * @returns {Promise<void>}
   */
  open(trigger) {
    if (cart.state && cart.drawerCount !== cart.state.item_count) cart.refresh().catch(() => {});
    return super.open(trigger);
  }

  sectionSelected() {
    this.open();
  }

  sectionDeselected() {
    this.close();
  }

  teardown() {
    for (const id of (this.dataset.sections || '').split(',')) cart.unregisterSection(id.trim());
    super.teardown();
  }

  /** @returns {Object|null} The current cart. Read-only by convention. */
  get state() {
    return cart.state;
  }

  /**
   * @param {Object|Object[]} items
   * @returns {Promise<Object>}
   */
  addItem(items) {
    return cart.addItem(items);
  }

  /**
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  changeItem(options) {
    return cart.changeItem(options);
  }

  /**
   * @param {Object} options
   * @returns {Promise<Object>}
   */
  changeVariant(options) {
    return cart.changeVariant(options);
  }

  /**
   * @param {string} code
   * @returns {Promise<Object>}
   */
  applyDiscount(code) {
    return cart.applyDiscount(code);
  }

  /**
   * @param {string} note
   * @returns {Promise<Object>}
   */
  updateNote(note) {
    return cart.updateNote(note);
  }

  /** @returns {Promise<Object>} */
  refresh() {
    return cart.refresh();
  }

  /** @param {SubmitEvent} event */
  #onQuickAdd = async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.matches('[data-quick-add-form]')) return;

    event.preventDefault();

    const button = form.querySelector('[type="submit"]');
    button?.setAttribute('aria-busy', 'true');

    const next = form.nextElementSibling;
    const error = next instanceof HTMLElement && next.matches('[data-quick-add-error]') ? next : null;
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }

    try {
      const data = new FormData(form);
      const ids = data.getAll('items[][id]');
      if (ids.length) {
        // A bundle form posts several lines at once, like Shopify's own items[] form fields.
        const quantities = data.getAll('items[][quantity]');
        await cart.addItem(ids.map((id, index) => ({ id: Number(id), quantity: Number(quantities[index] || 1) })));
      } else {
        await cart.addItem({
          id: Number(data.get('id')),
          quantity: Number(data.get('quantity') || 1)
        });
      }
    } catch (failure) {
      if (failure?.name === 'AbortError' || !error) return;

      error.textContent = failure?.message || themeString('cartError', '');
      error.hidden = false;
    } finally {
      button?.removeAttribute('aria-busy');
    }
  };
}

defineComponent('cart-drawer', CartDrawer);

export class CartUpsell extends BaseComponent {
  static requiredRefs = ['list'];

  /** @type {AbortController|null} */
  #request = null;

  #loadedFor = null;

  setup() {
    this.on(this, 'click', this.#onClick);

    this.on(document.body, EVENTS.OVERLAY_OPEN, (event) => {
      if (event.detail?.type !== 'cart') return;
      this.load();
    });

    this.on(document.body, EVENTS.CART_UPDATED, () => {
      this.#loadedFor = null;
    });
  }

  teardown() {
    this.#request?.abort();
    this.#request = null;
  }

  /** @returns {string|null} */
  get productId() {
    return this.dataset.productId || null;
  }

  /**
   * @returns {number} Shopify caps this endpoint at ten, and asking for more
   *   errors rather than truncating.
   */
  get limit() {
    return Math.min(Number(this.dataset.limit) || 2, 10);
  }

  /** @returns {Promise<boolean>} */
  async load() {
    const id = this.productId;
    if (!id || this.#loadedFor === id) return false;

    this.#request?.abort();
    this.#request = new AbortController();

    const params = new URLSearchParams({
      product_id: id,
      limit: String(this.limit),
      intent: this.dataset.intent || 'complementary'
    });

    try {
      const response = await fetch(`${getRoute('productRecommendations')}.json?${params}`, {
        signal: this.#request.signal,
        headers: { Accept: 'application/json' }
      });

      if (!response.ok) throw new Error(`Request failed with ${response.status}`);

      const data = await response.json();
      const products = (data.products || []).filter((product) => product.available);

      if (products.length === 0) {
        this.remove();
        return false;
      }

      this.#render(products);
      this.#loadedFor = id;
      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;

      console.warn('[theme] Cart recommendations could not be loaded.', error);
      this.remove();
      return false;
    } finally {
      this.#request = null;
    }
  }

  /** @param {Object[]} products */
  #render(products) {
    const template = this.refs.template;
    const list = this.refs.list;

    if (!(template instanceof HTMLTemplateElement)) return;

    list.replaceChildren();

    for (const product of products) {
      const node = template.content.cloneNode(true);
      const root = node.querySelector('[data-upsell-item]');
      if (!root) continue;

      root.dataset.productId = String(product.id);

      const image = node.querySelector('[data-upsell-image]');
      if (image instanceof HTMLImageElement && product.featured_image) {
        image.src = product.featured_image;
        image.alt = '';
      }

      const title = node.querySelector('[data-upsell-title]');
      if (title instanceof HTMLElement) {
        title.textContent = product.title;
        if (title instanceof HTMLAnchorElement) title.href = product.url;
      }

      const price = node.querySelector('[data-upsell-price]');
      if (price instanceof HTMLElement) price.textContent = formatMoney(product.price);

      const select = node.querySelector('[data-upsell-variant]');
      const available = product.variants.filter((variant) => variant.available);

      if (select instanceof HTMLSelectElement) {
        if (product.variants.length > 1) {
          select.replaceChildren(
            ...available.map((variant) => {
              const option = document.createElement('option');
              option.value = String(variant.id);
              option.textContent = variant.title;
              return option;
            })
          );

          select.id = `UpsellVariant-${product.id}`;
          select.hidden = false;

          const label = node.querySelector('[data-upsell-variant-label]');
          if (label instanceof HTMLLabelElement) label.htmlFor = select.id;
        } else {
          select.hidden = true;
          select.replaceChildren();
        }
      }

      const button = node.querySelector('[data-upsell-add]');
      if (button instanceof HTMLElement) {
        button.dataset.variantId = String(available[0]?.id ?? product.variants[0]?.id ?? '');
      }

      list.appendChild(node);
    }

    this.refs.heading?.removeAttribute('hidden');
    this.removeAttribute('hidden');
  }

  /** @param {MouseEvent} event */
  #onClick = async (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-upsell-add]') : null;
    if (!(button instanceof HTMLElement)) return;

    event.preventDefault();

    const item = button.closest('[data-upsell-item]');
    const select = item?.querySelector('[data-upsell-variant]');
    const id = select instanceof HTMLSelectElement && !select.hidden ? select.value : button.dataset.variantId;

    if (!id) return;

    button.setAttribute('disabled', '');
    button.setAttribute('aria-busy', 'true');

    try {
      await cart.addItem({ id: Number(id), quantity: 1 });
    } catch (error) {
      announceUrgent(error?.message || themeString('cartError', ''));
    } finally {
      button.removeAttribute('disabled');
      button.removeAttribute('aria-busy');
    }
  };
}

defineComponent('cart-upsell', CartUpsell);

export class CartFreeGift extends BaseComponent {
  setup() {
    if (this.refs.claim) {
      this.on(this.refs.claim, 'click', (event) => {
        event.preventDefault();
        this.claim();
      });
    }

    this.on(document.body, EVENTS.CART_UPDATED, (event) => {
      this.render(event.detail?.cart);
    });

    this.render(window.Theme?.cart);
  }

  /** @returns {number} Threshold in cents. */
  get threshold() {
    return Number(this.dataset.threshold) || 0;
  }

  /** @returns {string|null} */
  get variantId() {
    return this.dataset.variantId || null;
  }

  /** @returns {boolean} */
  get claimed() {
    return this.dataset.claimed === 'true';
  }

  /** @returns {Promise<boolean>} */
  async claim() {
    if (!this.variantId || this.claimed) return false;

    this.setLoading(true);

    try {
      await cart.addItem({
        id: Number(this.variantId),
        quantity: 1,
        properties: { _free_gift: 'true' }
      });

      announce(themeString('freeGiftClaimed', ''));
      return true;
    } catch (error) {
      announceUrgent(error?.message || themeString('cartError', ''));
      return false;
    } finally {
      this.setLoading(false);
    }
  }

  /** @param {Object} [state] The cart, as returned by Shopify. */
  render(state) {
    const subtotal = Number(state?.items_subtotal_price ?? 0);
    const remaining = Math.max(0, this.threshold - subtotal);
    const earned = remaining === 0;

    this.toggleAttribute('data-earned', earned);

    if (this.refs.message instanceof HTMLElement) {
      this.refs.message.textContent = earned
        ? themeString('freeGiftEarned', '')
        : themeString('freeGiftRemaining', '', { amount: formatMoney(remaining) });
    }

    if (this.refs.claim instanceof HTMLElement) this.refs.claim.hidden = !earned || this.claimed;
  }
}

defineComponent('cart-free-gift', CartFreeGift);

export default cart;
