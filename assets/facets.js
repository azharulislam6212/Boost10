/** @module @theme/facets */

import { BaseComponent, defineComponent } from '@theme/component';
import { DrawerComponent } from '@theme/dialog';
import { EVENTS, filterUpdateDetail } from '@theme/events';
import { fetchSection } from '@theme/section-renderer';
import { morph } from '@theme/morph';
import { motionEnabled } from '@theme/motion-engine';
import { announce, announceUrgent, clamp, debounce, formatMoney, themeString } from '@theme/utilities';

/** @type {Map<string, boolean>} */
const openLists = new Map();

const LIST_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** @param {HTMLElement} list */
function listKey(list) {
  return /** @type {HTMLElement|null} */ (list.closest('[data-morph-key]'))?.dataset.morphKey || '';
}

/**
 * @param {HTMLElement} list
 * @param {boolean} expand
 * @param {boolean} [animate=true]
 */
function setListOpen(list, expand, animate = true) {
  const extras = /** @type {HTMLElement[]} */ ([...list.querySelectorAll(':scope > [data-facet-extra]')]);
  const button = list.parentElement?.querySelector(':scope > [data-facet-more]');

  const from = list.getBoundingClientRect().height;
  list.getAnimations().forEach((running) => running.cancel());
  for (const item of extras) item.getAnimations().forEach((running) => running.cancel());

  list.toggleAttribute('data-expanded', expand);
  if (button instanceof HTMLElement) {
    button.setAttribute('aria-expanded', String(expand));
    const label = button.querySelector('[data-facet-more-label]');
    const text = expand ? button.dataset.labelLess : button.dataset.labelMore;
    if (label && text) label.textContent = text;
  }

  for (const item of extras) item.hidden = !expand;
  if (!animate || !motionEnabled()) return;

  const to = list.getBoundingClientRect().height;
  if (from === to) return;

  if (!expand) for (const item of extras) item.hidden = false;

  list.style.overflow = 'hidden';
  const motion = list.animate({ height: [`${from}px`, `${to}px`] }, { duration: 460, easing: LIST_EASE });

  if (expand) {
    extras.forEach((item, index) => {
      item.animate(
        { opacity: [0, 1], transform: ['translateY(0.6rem)', 'none'] },
        { duration: 360, delay: Math.min(index, 8) * 30, easing: LIST_EASE, fill: 'backwards' }
      );
    });
  }

  motion.finished
    .then(() => {
      if (!expand) for (const item of extras) item.hidden = true;
    })
    .catch(() => {})
    .finally(() => {
      if (!list.getAnimations().length) list.style.overflow = '';
    });
}

/** @param {ParentNode|null} root */
function restoreLists(root) {
  if (!root) return;
  for (const list of root.querySelectorAll('[data-facet-list]')) {
    const open = openLists.get(listKey(/** @type {HTMLElement} */ (list)));
    if (open !== undefined) setListOpen(/** @type {HTMLElement} */ (list), open, false);
  }
}

export class FacetFilters extends BaseComponent {
  static requiredRefs = ['form'];

  /** @type {AbortController|null} */
  #request = null;

  #currentUrl = window.location.href;

  setup() {
    this.#currentUrl = window.location.href;

    this.on(this.refs.form, 'submit', (event) => {
      event.preventDefault();

      const drawer = this.deferred ? this.closest('facet-drawer') : null;
      if (drawer instanceof FacetDrawer) {
        drawer.applyAndClose();
        return;
      }

      this.apply();
    });

    this.on(this.refs.form, 'change', this.#onChange);

    this.on(this.refs.form, 'click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-facet-more]') : null;
      const list = button?.parentElement?.querySelector(':scope > [data-facet-list]');
      if (!(list instanceof HTMLElement)) return;

      event.preventDefault();
      const expand = !list.hasAttribute('data-expanded');
      openLists.set(listKey(list), expand);
      setListOpen(list, expand);
    });

    restoreLists(this.refs.form);

    this.on(this.closest('results-list') || this, 'click', this.#onClick);

    this.on(window, 'popstate', () => this.apply({ url: window.location.href, push: false }));

    this.#syncActiveCount();
  }

  teardown() {
    this.#request?.abort();
    this.#request = null;
  }

  /**
   * The drawer's form waits for its Apply button instead of filtering on every change.
   * @returns {boolean}
   */
  get deferred() {
    return this.hasAttribute('data-deferred');
  }

  /** @returns {string} The section id to re-render. */
  get sectionId() {
    return this.dataset.sectionId || '';
  }

  /** @returns {ResultsList|null} The results container this instance drives. */
  get results() {
    const id = this.dataset.results;
    const element = id ? document.getElementById(id) : null;
    return element?.closest('results-list') || document.querySelector('results-list');
  }

  /** @returns {number} How many filter values are currently selected. */
  get activeCount() {
    return this.#selectedInputs().length;
  }

  /** @returns {string} */
  buildUrl() {
    const data = new FormData(this.refs.form);
    const params = new URLSearchParams();

    for (const [key, value] of data.entries()) {
      if (value === '' || value === null) continue;
      params.append(key, String(value));
    }

    params.delete('page');

    const query = params.toString();
    return `${window.location.pathname}${query ? `?${query}` : ''}`;
  }

  /**
   * @param {Object} [options]
   * @param {string} [options.url] Use this URL instead of building one.
   * @param {boolean} [options.push=true] Write a history entry.
   * @param {boolean} [options.focus=true] Move focus to the results.
   * @returns {Promise<boolean>}
   */
  async apply({ url, push = true, focus = true } = {}) {
    const target = url || this.buildUrl();

    if (target === this.#currentUrl && !url) return false;

    this.#request?.abort();
    this.#request = new AbortController();

    this.#setLoading(true);

    try {
      const html = await fetchSection(this.sectionId, {
        url: target,
        signal: this.#request.signal,
        cache: false
      });

      this.#currentUrl = target;
      if (push) window.history.pushState({ filters: true }, '', target);

      this.results?.update(html, { focus, scroll: true });
      this.#updateFilterMarkup(html);
      this.#syncActiveCount();

      for (const range of this.querySelectorAll('price-range')) range.sync?.();

      this.dispatch(
        EVENTS.FILTER_UPDATE,
        filterUpdateDetail(target, { activeCount: this.activeCount })
      );

      return true;
    } catch (error) {
      if (error?.name === 'AbortError') return false;

      console.error('[theme] Filtering failed.', error);
      announceUrgent(themeString('networkError', ''));
      window.location.assign(target);
      return false;
    } finally {
      this.#setLoading(false);
      this.#request = null;
    }
  }

  /**
   * @param {string} name - One input name, or several separated by commas
   * @param {string} [value]
   * @returns {Promise<void>}
   */
  async remove(name, value) {
    const names = String(name || '').split(',');

    for (const input of this.#selectedInputs()) {
      if (!names.includes(input.name)) continue;
      if (value !== undefined && input.value !== value) continue;

      if (input.type === 'checkbox' || input.type === 'radio') {
        input.checked = false;
      } else {
        input.value = '';
      }
    }

    await this.apply();
  }

  /** @returns {Promise<void>} */
  async clearAll() {
    for (const input of this.#selectedInputs()) {
      if (input.type === 'checkbox' || input.type === 'radio') {
        input.checked = false;
      } else {
        input.value = '';
      }
    }

    for (const range of this.querySelectorAll('price-range')) range.reset?.();

    await this.apply();
  }

  /** @returns {HTMLInputElement[]} */
  #selectedInputs() {
    return Array.from(this.refs.form.elements).filter((element) => {
      if (!(element instanceof HTMLInputElement) && !(element instanceof HTMLSelectElement)) return false;
      if (!element.name || !element.name.startsWith('filter')) return false;

      if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio')) {
        return element.checked;
      }

      return element.value !== '';
    });
  }

  /** @param {string} html */
  #updateFilterMarkup(html) {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    const nextForm = parsed.querySelector('facet-filters [data-ref="form"]');

    if (nextForm) morph(this.refs.form, nextForm);

    const nextActive = parsed.querySelector('facet-filters [data-ref="active"]');
    if (nextActive && this.refs.active instanceof HTMLElement) morph(this.refs.active, nextActive);

    const drawer = document.querySelector('facet-drawer [data-ref="form"]');
    if (drawer && nextForm && drawer !== this.refs.form) morph(drawer, nextForm.cloneNode(true));

    restoreLists(this.refs.form);
    if (drawer !== this.refs.form) restoreLists(drawer);
  }

  #syncActiveCount() {
    const count = this.activeCount;

    this.dataset.activeCount = String(count);

    for (const badge of document.querySelectorAll('[data-facet-count]')) {
      badge.textContent = count > 0 ? String(count) : '';
      badge.toggleAttribute('hidden', count === 0);
    }

    if (this.refs.clear instanceof HTMLElement) this.refs.clear.toggleAttribute('hidden', count === 0);
  }

  /** @param {Event} event */
  #onChange = (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    if (target.closest('price-range')) return;
    if (this.deferred) return;

    this.apply();
  };

  /** @param {MouseEvent} event */
  #onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const owner = target.closest('facet-filters');
    if (owner && owner !== this) return;
    if (!owner && this.closest('results-list')?.querySelector('facet-filters') !== this) return;

    const remove = target.closest('[data-remove-filter]');
    if (remove instanceof HTMLElement) {
      event.preventDefault();
      this.remove(remove.dataset.filterName, remove.dataset.filterValue);
      return;
    }

    if (target.closest('[data-ref="clear"], [data-clear-filters]')) {
      event.preventDefault();
      this.clearAll();
    }
  };

  /** @param {boolean} loading */
  #setLoading(loading) {
    this.toggleAttribute('data-loading', loading);
    this.refs.form.setAttribute('aria-busy', loading ? 'true' : 'false');
    document.documentElement.toggleAttribute('data-filtering', loading);
  }
}

defineComponent('facet-filters', FacetFilters);

export class FacetDrawer extends DrawerComponent {
  get overlayType() {
    return 'facets';
  }

  setup() {
    super.setup();

    this.on(this, 'click', (event) => {
      const target = event.target instanceof Element ? event.target : null;

      if (target?.closest('[data-drawer-clear]')) {
        event.preventDefault();
        this.filters?.clearAll();
        return;
      }

      if (!target?.closest('[data-apply-filters]')) return;

      event.preventDefault();
      this.applyAndClose();
    });
  }

  /** @returns {FacetFilters|null} The drawer's own filter form, not the sidebar's. */
  get filters() {
    const filters = this.querySelector('facet-filters');
    return filters instanceof FacetFilters ? filters : null;
  }

  /** @returns {Promise<void>} */
  async applyAndClose() {
    const filters = this.filters;
    await this.close();
    await filters?.apply();
  }
}

defineComponent('facet-drawer', FacetDrawer);

export class PriceRange extends BaseComponent {
  static requiredRefs = ['min', 'max'];

  static COMMIT_DELAY = 800;

  setup() {
    const commit = debounce((edited) => {
      this.#clampAgainstEachOther(edited);
      this.#paint();
      this.commit();
    }, PriceRange.COMMIT_DELAY);

    for (const input of [this.refs.min, this.refs.max]) {
      this.on(input, 'input', () => {
        this.#paint();
        if (this.#isSettled(input)) commit(input);
      });

      this.on(input, 'change', () => {
        commit.cancel();
        this.#clampAgainstEachOther(input);
        this.#paint();
        this.commit();
      });
    }

    for (const [thumb, input] of [
      [this.refs.minThumb, this.refs.min],
      [this.refs.maxThumb, this.refs.max]
    ]) {
      if (!(thumb instanceof HTMLInputElement)) continue;

      this.on(thumb, 'input', () => {
        input.value = thumb.value;
        this.#clampAgainstEachOther(input);
        this.#paint();
      });

      this.on(thumb, 'change', () => this.commit());
    }

    this.on(this, 'click', (event) => {
      const reset = event.target instanceof Element ? event.target.closest('[data-price-reset]') : null;
      if (!reset) return;

      event.preventDefault();
      this.reset();
      this.commit();
    });

    this.#paint();
  }

  /** @returns {number} Lowest selectable price, in cents. */
  get floor() {
    return Number(this.dataset.min) || 0;
  }

  /** @returns {number} Highest selectable price, in cents. */
  get ceiling() {
    return Number(this.dataset.max) || 0;
  }

  /** @returns {{ min: number|null, max: number|null }} Values in cents. */
  get value() {
    const min = this.refs.min.value === '' ? null : Number(this.refs.min.value) * 100;
    const max = this.refs.max.value === '' ? null : Number(this.refs.max.value) * 100;
    return { min, max };
  }

  sync() {
    this.#paint();
  }

  reset() {
    this.refs.min.value = '';
    this.refs.max.value = '';
    this.#paint();
  }

  commit() {
    const { min, max } = this.value;

    announce(
      themeString('facetsPriceRange', '', {
        min: formatMoney(min ?? this.floor),
        max: formatMoney(max ?? this.ceiling)
      })
    );

    const filters = this.closest('facet-filters');
    if (filters instanceof FacetFilters && filters.deferred) return;

    filters?.apply?.({ focus: false });
  }

  /**
   * @param {HTMLInputElement} input
   * @returns {boolean}
   */
  #isSettled(input) {
    return input.validity.valid && !/[.,]$/.test(input.value);
  }

  /** @param {HTMLInputElement} edited */
  #clampAgainstEachOther(edited) {
    const min = this.refs.min;
    const max = this.refs.max;

    if (min.value === '' || max.value === '') return;

    const minValue = Number(min.value);
    const maxValue = Number(max.value);

    if (minValue <= maxValue) return;

    if (edited === min) {
      max.value = String(minValue);
    } else {
      min.value = String(maxValue);
    }
  }

  #paint() {
    const span = this.ceiling - this.floor;
    if (span <= 0) return;

    const { min, max } = this.value;
    const start = clamp((((min ?? this.floor) - this.floor) / span) * 100, 0, 100);
    const end = clamp((((max ?? this.ceiling) - this.floor) / span) * 100, 0, 100);

    this.style.setProperty('--range-start', `${start}%`);
    this.style.setProperty('--range-end', `${end}%`);

    if (this.refs.minThumb instanceof HTMLInputElement) this.refs.minThumb.value = String((min ?? this.floor) / 100);
    if (this.refs.maxThumb instanceof HTMLInputElement) this.refs.maxThumb.value = String((max ?? this.ceiling) / 100);

    if (this.refs.output instanceof HTMLElement) {
      this.refs.output.textContent = themeString('facetsPriceRange', '', {
        min: formatMoney(min ?? this.floor),
        max: formatMoney(max ?? this.ceiling)
      });
    }
  }
}

defineComponent('price-range', PriceRange);

export class SortBy extends BaseComponent {
  static requiredRefs = ['select'];

  setup() {
    this.on(this.refs.select, 'change', () => this.apply());
  }

  /** @returns {string} */
  get value() {
    return this.refs.select.value;
  }

  /** @returns {Promise<void>} */
  async apply() {
    const filters = this.closest('facet-filters') || document.querySelector('facet-filters');

    const label = this.refs.select.selectedOptions[0]?.textContent?.trim();
    if (label) announce(themeString('facetsSortedBy', '', { sort: label }));

    if (filters) {
      await filters.apply({ focus: false });
      return;
    }

    const url = new URL(window.location.href);
    url.searchParams.set('sort_by', this.value);
    url.searchParams.delete('page');
    window.location.assign(url.toString());
  }
}

defineComponent('sort-by', SortBy);

export class LayoutToggle extends BaseComponent {
  setup() {
    this.on(this, 'click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-view-option]') : null;
      if (!(button instanceof HTMLElement)) return;

      event.preventDefault();
      this.select(button.dataset.viewOption);
    });

    this.select('grid', { announce: false });
  }

  /** @returns {HTMLElement|null} */
  get target() {
    const id = this.dataset.target;
    return (id && document.getElementById(id)) || this.closest('results-list')?.querySelector('[data-product-grid]') || null;
  }

  /**
   * @param {string} view
   * @param {{ announce?: boolean }} [options]
   */
  select(view, { announce: shouldAnnounce = true } = {}) {
    const next = view === 'list' ? 'list' : 'grid';

    const target = this.target;
    if (target) target.dataset.view = next;

    for (const button of this.querySelectorAll('[data-view-option]')) {
      button.setAttribute('aria-pressed', String(button.dataset.viewOption === next));
    }

    if (shouldAnnounce) announce(themeString(next === 'list' ? 'viewList' : 'viewGrid', ''));
  }
}

defineComponent('layout-toggle', LayoutToggle);

export default { FacetFilters, FacetDrawer, PriceRange, SortBy, LayoutToggle };
