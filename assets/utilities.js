/** @module @theme/utilities */

export class RequestError extends Error {
  /**
   * @param {string} message Customer-facing, already-translated message.
   * @param {Object} [options]
   * @param {number|null} [options.status]
   * @param {*} [options.body] Parsed response body, when there was one.
   */
  constructor(message, { status = null, body = null } = {}) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.body = body;
  }
}

export class CartError extends RequestError {
  /**
   * @param {string} message
   * @param {Object} [options]
   * @param {number|null} [options.status]
   * @param {*} [options.body]
   * @param {number|null} [options.line]
   */
  constructor(message, { status = null, body = null, line = null } = {}) {
    super(message, { status, body });
    this.name = 'CartError';
    this.line = line;
  }
}

/**
 * @param {'json'|'javascript'|'html'} [type='json'] Value used for `Accept`.
 * @param {Object} [options]
 * @param {string} [options.method='POST']
 * @param {Object|string|FormData|null} [options.body]
 * @param {AbortSignal} [options.signal]
 * @param {Record<string, string>} [options.headers] Extra headers, merged last.
 * @returns {RequestInit}
 * @example
 * const response = await fetch(
 *   `${Theme.routes.cartAdd}.js`,
 *   fetchConfig('json', { body: { items }, signal: this.signal })
 * );
 */
export function fetchConfig(type = 'json', { method = 'POST', body = null, signal, headers = {} } = {}) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  /** @type {Record<string, string>} */
  const baseHeaders = {
    Accept: type === 'html' ? 'text/html' : `application/${type}`,
    'X-Requested-With': 'XMLHttpRequest'
  };

  if (!isFormData) baseHeaders['Content-Type'] = type === 'javascript' ? 'application/javascript' : 'application/json';

  /** @type {RequestInit} */
  const config = { method, headers: { ...baseHeaders, ...headers } };

  if (signal) config.signal = signal;

  if (body !== null && body !== undefined) {
    if (isFormData || typeof body === 'string') {
      config.body = body;
    } else {
      config.body = JSON.stringify(body);
    }
  }

  return config;
}

/**
 * @param {Response} response
 * @param {Object} [options]
 * @param {typeof RequestError} [options.ErrorClass=RequestError]
 * @param {string} [options.fallbackMessage]
 * @returns {Promise<any>}
 * @throws {RequestError}
 */
export async function parseResponse(response, { ErrorClass = RequestError, fallbackMessage } = {}) {
  const contentType = response.headers.get('content-type') || '';
  const isJSON = contentType.includes('application/json');
  const body = isJSON ? await response.json().catch(() => null) : await response.text();

  const failed = !response.ok || (isJSON && body && (body.status || body.errors));

  if (failed) {
    const message =
      (isJSON && (body?.description || body?.message)) ||
      fallbackMessage ||
      themeString('networkError', 'Something went wrong. Please try again.');

    throw new ErrorClass(message, { status: response.status, body });
  }

  return body;
}

/**
 * @param {string} name Key from `Theme.routes`, e.g. `'cartAdd'`.
 * @param {Object} [options]
 * @param {boolean} [options.json=false] Append `.js` for the AJAX endpoints.
 * @returns {string}
 */
export function getRoute(name, { json = false } = {}) {
  const route = globalThis.Theme?.routes?.[name];

  if (!route) {
    console.warn(`[theme] Unknown route "${name}". Check the routes map in theme.liquid.`);
    return json ? '/' : '/';
  }

  return json ? `${route}.js` : route;
}

/**
 * @param {string} key
 * @param {string} [fallback='']
 * @param {Record<string, string|number>} [replacements] Replaces `[token]` placeholders.
 * @returns {string}
 */
export function themeString(key, fallback = '', replacements = {}) {
  let value = decodeEntities(globalThis.Theme?.strings?.[key] ?? fallback);

  for (const [token, replacement] of Object.entries(replacements)) {
    value = value.replaceAll(`[${token}]`, String(replacement));
  }

  return value;
}

/** @type {HTMLTextAreaElement|null} */
let entityDecoder = null;

/**
 * @param {string} value
 * @returns {string}
 */
function decodeEntities(value) {
  if (typeof value !== 'string' || !value.includes('&') || typeof document === 'undefined') return value;
  entityDecoder ??= document.createElement('textarea');
  entityDecoder.innerHTML = value;
  return entityDecoder.value;
}

/**
 * @template {(...args: any[]) => any} T
 * @param {T} fn
 * @param {number} [wait=300]
 * @param {Object} [options]
 * @param {boolean} [options.leading=false] Fire on the first call instead of the last.
 * @returns {T & { cancel: () => void }}
 */
export function debounce(fn, wait = 300, { leading = false } = {}) {
  let timer = null;

  const debounced = function (...args) {
    const callNow = leading && timer === null;

    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!leading) fn.apply(this, args);
    }, wait);

    if (callNow) fn.apply(this, args);
  };

  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  return /** @type {any} */ (debounced);
}

/**
 * @template {(...args: any[]) => any} T
 * @param {T} fn
 * @param {number} [limit=200]
 * @returns {T & { cancel: () => void }}
 */
export function throttle(fn, limit = 200) {
  let lastRun = 0;
  let timer = null;

  const throttled = function (...args) {
    const now = Date.now();
    const remaining = limit - (now - lastRun);

    if (remaining <= 0) {
      clearTimeout(timer);
      timer = null;
      lastRun = now;
      fn.apply(this, args);
    } else if (timer === null) {
      timer = setTimeout(() => {
        lastRun = Date.now();
        timer = null;
        fn.apply(this, args);
      }, remaining);
    }
  };

  throttled.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };

  return /** @type {any} */ (throttled);
}

/**
 * @template {(...args: any[]) => any} T
 * @param {T} fn
 * @returns {T & { cancel: () => void }}
 */
export function rafThrottle(fn) {
  let frame = null;
  let lastArgs = null;

  const throttled = function (...args) {
    lastArgs = args;
    if (frame !== null) return;

    frame = requestAnimationFrame(() => {
      frame = null;
      fn.apply(this, lastArgs);
    });
  };

  throttled.cancel = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  };

  return /** @type {any} */ (throttled);
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** @returns {Promise<void>} */
export function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * @param {() => void} fn
 * @param {number} [timeout=2000]
 * @returns {number}
 */
export function whenIdle(fn, timeout = 2000) {
  if (typeof requestIdleCallback === 'function') {
    return requestIdleCallback(fn, { timeout });
  }
  return setTimeout(fn, 1);
}

const MONEY_PATTERN = /\{\{\s*(\w+)\s*\}\}/;

/**
 * @param {number|string} cents Amount in the store's minor unit.
 * @param {string} [format] Defaults to `Theme.shop.moneyFormat`.
 * @returns {string}
 * @example
 * formatMoney(2599, '${{amount}}'); // "$25.99"
 */
export function formatMoney(cents, format) {
  const moneyFormat = format || globalThis.Theme?.shop?.moneyFormat || '${{amount}}';
  const value = typeof cents === 'string' ? Number(cents.replace(/[^0-9.-]/g, '')) : Number(cents);

  if (!Number.isFinite(value)) return '';

  const match = moneyFormat.match(MONEY_PATTERN);
  const placeholder = match ? match[1] : 'amount';

  /**
   * @param {number} number
   * @param {number} precision
   * @param {string} thousands
   * @param {string} decimal
   * @returns {string}
   */
  const withDelimiters = (number, precision, thousands, decimal) => {
    const fixed = (number / 100).toFixed(precision);
    const [whole, fraction] = fixed.split('.');
    const grouped = whole.replace(/(\d)(?=(\d\d\d)+(?!\d))/g, `$1${thousands}`);
    return fraction ? `${grouped}${decimal}${fraction}` : grouped;
  };

  let formatted;

  switch (placeholder) {
    case 'amount_no_decimals':
      formatted = withDelimiters(value, 0, ',', '.');
      break;
    case 'amount_with_comma_separator':
      formatted = withDelimiters(value, 2, '.', ',');
      break;
    case 'amount_no_decimals_with_comma_separator':
      formatted = withDelimiters(value, 0, '.', ',');
      break;
    case 'amount_with_apostrophe_separator':
      formatted = withDelimiters(value, 2, "'", '.');
      break;
    case 'amount_with_space_separator':
      formatted = withDelimiters(value, 2, ' ', ',');
      break;
    case 'amount_no_decimals_with_space_separator':
      formatted = withDelimiters(value, 0, ' ', ',');
      break;
    case 'amount_with_period_and_space_separator':
      formatted = withDelimiters(value, 2, ' ', '.');
      break;
    case 'amount':
    default:
      formatted = withDelimiters(value, 2, ',', '.');
      break;
  }

  return moneyFormat.replace(MONEY_PATTERN, formatted);
}

/**
 * @param {string} message Already-translated text.
 * @param {'polite'|'assertive'} [priority='polite']
 */
export function announce(message, priority = 'polite') {
  if (!message) return;

  const id = priority === 'assertive' ? 'LiveRegionAssertive' : 'LiveRegion';
  const region = document.getElementById(id);

  if (!region) return;

  region.textContent = '';
  requestAnimationFrame(() => {
    region.textContent = message;
  });
}

/** @param {string} message */
export function announceUrgent(message) {
  announce(message, 'assertive');
}

const STORAGE_PREFIX = () => globalThis.Theme?.storageKey || 'theme';

let storageAvailable = null;

/** @returns {boolean} */
function canUseStorage() {
  if (storageAvailable !== null) return storageAvailable;

  try {
    const probe = '__theme__';
    window.localStorage.setItem(probe, probe);
    window.localStorage.removeItem(probe);
    storageAvailable = true;
  } catch {
    storageAvailable = false;
  }

  return storageAvailable;
}

export const storage = {
  /**
   * @param {string} key
   * @param {*} [fallback=null]
   * @returns {*}
   */
  get(key, fallback = null) {
    if (!canUseStorage()) return fallback;

    try {
      const raw = window.localStorage.getItem(`${STORAGE_PREFIX()}:${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },

  /**
   * @param {string} key
   * @param {*} value Must be JSON-serialisable.
   * @returns {boolean} `false` when the write was rejected.
   */
  set(key, value) {
    if (!canUseStorage()) return false;

    try {
      window.localStorage.setItem(`${STORAGE_PREFIX()}:${key}`, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },

  /**
   * @param {string} key
   * @returns {boolean}
   */
  remove(key) {
    if (!canUseStorage()) return false;

    try {
      window.localStorage.removeItem(`${STORAGE_PREFIX()}:${key}`);
      return true;
    } catch {
      return false;
    }
  },

  /**
   * @param {string} key
   * @returns {boolean}
   */
  has(key) {
    return this.get(key, undefined) !== undefined;
  },

  /** @returns {boolean} Whether writes will succeed at all. */
  get available() {
    return canUseStorage();
  }
};

/**
 * @param {string} query
 * @returns {boolean}
 */
export function matchesQuery(query) {
  return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/** @returns {boolean} */
export function prefersReducedMotion() {
  return matchesQuery('(prefers-reduced-motion: reduce)');
}

/** @returns {boolean} Whether the primary pointer is coarse (touch). */
export function isTouchDevice() {
  return matchesQuery('(hover: none) and (pointer: coarse)');
}

/** @returns {boolean} Whether the storefront is being viewed in the Theme Editor. */
export function isDesignMode() {
  return Boolean(globalThis.Shopify?.designMode || globalThis.Theme?.template?.designMode);
}

/** @returns {boolean} */
export function isRTL() {
  return document.documentElement.getAttribute('dir') === 'rtl';
}

/**
 * @param {Element|null} element
 * @returns {boolean}
 */
export function isVisible(element) {
  if (!element) return false;
  return Boolean(element.getClientRects().length);
}

/**
 * @param {Element} element
 * @param {number} [threshold=0] Fraction of the element that must be inside.
 * @returns {boolean}
 */
export function isInViewport(element, threshold = 0) {
  if (!element) return false;

  const rect = element.getBoundingClientRect();
  const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
  const offsetY = rect.height * threshold;
  const offsetX = rect.width * threshold;

  return (
    rect.bottom - offsetY > 0 &&
    rect.right - offsetX > 0 &&
    rect.top + offsetY < viewportHeight &&
    rect.left + offsetX < viewportWidth
  );
}

/**
 * @param {Element} element
 * @param {(entry: IntersectionObserverEntry) => void} callback
 * @param {IntersectionObserverInit} [options]
 * @returns {() => void} Disconnect function.
 */
export function onVisible(element, callback, options = { rootMargin: '200px 0px' }) {
  if (!element || typeof IntersectionObserver !== 'function') {
    callback(/** @type {any} */ (null));
    return () => {};
  }

  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.disconnect();
      callback(entry);
    }
  }, options);

  observer.observe(element);

  return () => observer.disconnect();
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  'audio[controls]',
  'video[controls]',
  'summary',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex^="-"])'
].join(',');

/**
 * @param {ParentNode} container
 * @returns {HTMLElement[]} Focusable descendants, in document order.
 */
export function getFocusableElements(container) {
  if (!container) return [];

  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (element) => isVisible(element) && !element.closest('[inert]') && !element.hasAttribute('aria-hidden')
  );
}

/**
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @param {HTMLElement|null} [options.initialFocus] Defaults to the first focusable child.
 * @param {AbortSignal} [options.signal] Releases the trap when aborted.
 * @returns {() => void} Release function that restores the previous focus.
 */
/**
 * @param {Element|null} element
 * @returns {{ id: string, selector: string, scopeKey: string }|null}
 */
function describeFocusTarget(element) {
  if (!(element instanceof HTMLElement) || element === document.body) return null;

  const attributes = ['data-overlay-open', 'data-overlay-toggle', 'data-product-url', 'data-section-id', 'aria-controls', 'name', 'href'];
  const parts = attributes
    .filter((name) => element.hasAttribute(name))
    .map((name) => `[${name}="${CSS.escape(element.getAttribute(name) || '')}"]`);

  return {
    id: element.id,
    selector: parts.length ? element.localName + parts.join('') : '',
    scopeKey: element.closest('[data-morph-key]')?.getAttribute('data-morph-key') || ''
  };
}

/**
 * @param {ReturnType<typeof describeFocusTarget>} opener
 * @returns {HTMLElement|null}
 */
function findFocusTarget(opener) {
  if (!opener) return null;

  if (opener.id) {
    const byId = document.getElementById(opener.id);
    if (byId) return byId;
  }

  if (!opener.selector) return null;

  const scope = opener.scopeKey
    ? document.querySelector(`[data-morph-key="${CSS.escape(opener.scopeKey)}"]`)
    : null;

  return /** @type {HTMLElement|null} */ ((scope || document).querySelector(opener.selector));
}

export function trapFocus(container, { initialFocus = null, signal } = {}) {
  const previouslyFocused = /** @type {HTMLElement|null} */ (document.activeElement);
  const controller = new AbortController();

  /** @param {KeyboardEvent} event */
  const onKeydown = (event) => {
    if (event.key !== 'Tab') return;

    const focusable = getFocusableElements(container);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && (active === first || !container.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  document.addEventListener('keydown', onKeydown, { signal: controller.signal });

  const target = initialFocus || getFocusableElements(container)[0] || container;
  if (target === container && !container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });

  const opener = describeFocusTarget(previouslyFocused);

  const release = () => {
    controller.abort();
    const target = previouslyFocused?.isConnected ? previouslyFocused : findFocusTarget(opener);
    if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
  };

  signal?.addEventListener('abort', release, { once: true });

  return release;
}

/**
 * @param {HTMLElement} element
 * @param {Object} handlers
 * @param {(detail: {distance: number, duration: number}) => void} [handlers.onSwipeLeft]
 * @param {(detail: {distance: number, duration: number}) => void} [handlers.onSwipeRight]
 * @param {(detail: {distance: number, duration: number}) => void} [handlers.onSwipeUp]
 * @param {(detail: {distance: number, duration: number}) => void} [handlers.onSwipeDown]
 * @param {Object} [options]
 * @param {number} [options.threshold=40] Minimum travel in px.
 * @param {number} [options.restraint=80] Maximum drift on the other axis.
 * @param {number} [options.maxDuration=600] Slower movements are drags, not swipes.
 * @param {AbortSignal} [options.signal]
 * @returns {() => void} Teardown function.
 */
export function createSwipeDetector(element, handlers = {}, { threshold = 40, restraint = 80, maxDuration = 600, signal } = {}) {
  const controller = new AbortController();
  const options = { signal: controller.signal, passive: true };

  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let tracking = false;

  /** @param {PointerEvent} event */
  const onPointerDown = (event) => {
    if (!event.isPrimary) return;
    tracking = true;
    startX = event.clientX;
    startY = event.clientY;
    startTime = performance.now();
  };

  /** @param {PointerEvent} event */
  const onPointerUp = (event) => {
    if (!tracking || !event.isPrimary) return;
    tracking = false;

    const deltaX = event.clientX - startX;
    const deltaY = event.clientY - startY;
    const duration = performance.now() - startTime;

    if (duration > maxDuration) return;

    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    if (absX >= threshold && absY <= restraint) {
      const handler = deltaX < 0 ? handlers.onSwipeLeft : handlers.onSwipeRight;
      handler?.({ distance: absX, duration });
    } else if (absY >= threshold && absX <= restraint) {
      const handler = deltaY < 0 ? handlers.onSwipeUp : handlers.onSwipeDown;
      handler?.({ distance: absY, duration });
    }
  };

  const onPointerCancel = () => {
    tracking = false;
  };

  element.addEventListener('pointerdown', onPointerDown, options);
  element.addEventListener('pointerup', onPointerUp, options);
  element.addEventListener('pointercancel', onPointerCancel, options);

  const destroy = () => controller.abort();
  signal?.addEventListener('abort', destroy, { once: true });

  return destroy;
}

/**
 * @param {HTMLElement} element
 * @param {(detail: {scale: number, centerX: number, centerY: number}) => void} onPinch
 * @param {Object} [options]
 * @param {() => void} [options.onPinchStart]
 * @param {() => void} [options.onPinchEnd]
 * @param {AbortSignal} [options.signal]
 * @returns {() => void} Teardown function.
 */
export function createPinchDetector(element, onPinch, { onPinchStart, onPinchEnd, signal } = {}) {
  const controller = new AbortController();
  const listenerOptions = { signal: controller.signal };

  /** @type {Map<number, PointerEvent>} */
  const pointers = new Map();
  let startDistance = 0;

  const distanceBetween = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  };

  const centerBetween = () => {
    const [a, b] = [...pointers.values()];
    return { centerX: (a.clientX + b.clientX) / 2, centerY: (a.clientY + b.clientY) / 2 };
  };

  /** @param {PointerEvent} event */
  const onPointerDown = (event) => {
    pointers.set(event.pointerId, event);
    if (pointers.size === 2) {
      startDistance = distanceBetween();
      onPinchStart?.();
    }
  };

  /** @param {PointerEvent} event */
  const onPointerMove = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, event);

    if (pointers.size !== 2 || startDistance === 0) return;

    event.preventDefault();
    const scale = distanceBetween() / startDistance;
    onPinch({ scale, ...centerBetween() });
  };

  /** @param {PointerEvent} event */
  const onPointerEnd = (event) => {
    if (!pointers.delete(event.pointerId)) return;
    if (pointers.size < 2 && startDistance !== 0) {
      startDistance = 0;
      onPinchEnd?.();
    }
  };

  element.addEventListener('pointerdown', onPointerDown, listenerOptions);
  element.addEventListener('pointermove', onPointerMove, { ...listenerOptions, passive: false });
  element.addEventListener('pointerup', onPointerEnd, listenerOptions);
  element.addEventListener('pointercancel', onPointerEnd, listenerOptions);
  element.addEventListener('pointerleave', onPointerEnd, listenerOptions);

  const destroy = () => controller.abort();
  signal?.addEventListener('abort', destroy, { once: true });

  return destroy;
}

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

let idCounter = 0;

/**
 * @param {string} [prefix='b10']
 * @returns {string}
 */
export function uniqueId(prefix = 'b10') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/**
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * @param {ParentNode|Element|null} source The script element, or a container to search.
 * @param {string} [selector] Required only when `source` is a container.
 * @param {*} [fallback=null]
 * @returns {*}
 */
export function parseJSONScript(source, selector, fallback = null) {
  const script = selector ? source?.querySelector(selector) : source;
  if (!script || typeof script.textContent !== 'string') return fallback;

  try {
    return JSON.parse(script.textContent || '');
  } catch (error) {
    console.warn(`[theme] Could not parse JSON from "${selector || script.nodeName}".`, error);
    return fallback;
  }
}

/**
 * @param {Element|null|undefined} element
 * @param {string} attribute
 * @param {*} [fallback=null]
 * @returns {*}
 */
export function parseJSONAttribute(element, attribute, fallback = null) {
  const raw = element?.getAttribute?.(attribute);
  if (raw == null || raw === '') return fallback;

  try {
    return JSON.parse(raw);
  } catch (error) {
    console.warn(`[theme] Could not parse JSON from the "${attribute}" attribute.`, error);
    return fallback;
  }
}

/**
 * @param {HTMLElement} button
 * @returns {HTMLElement} The element to write the label into.
 */
export function labelTarget(button) {
  const label = button.querySelector?.('[data-button-label]');
  return label instanceof HTMLElement ? label : button;
}

/** @param {Document|HTMLElement} [root=document] */
export function bufferOverlayTriggers(root = document) {
  root.addEventListener('click', (event) => {
    const trigger = event.target instanceof Element ? event.target.closest('[data-overlay-open]') : null;
    if (!trigger || trigger.hasAttribute('href')) return;

    const overlay = document.getElementById(trigger.getAttribute('data-overlay-open') ?? '');
    if (!overlay || !overlay.localName.includes('-') || customElements.get(overlay.localName)) return;

    event.preventDefault();
    customElements.whenDefined(overlay.localName).then(() => {
      requestAnimationFrame(() => {
        if (typeof overlay.open === 'function' && !overlay.isOpen) overlay.open(trigger);
      });
    });
  });
}

/**
 * @param {string} name Custom property name, with or without the leading dashes.
 * @param {string|number} value
 * @param {HTMLElement} [target=document.documentElement]
 */
export function setCssVar(name, value, target = document.documentElement) {
  const property = name.startsWith('--') ? name : `--${name}`;
  const next = String(value);
  if (target.style.getPropertyValue(property) === next) return;
  target.style.setProperty(property, next);
}

/**
 * @param {string} name
 * @param {HTMLElement} [target=document.documentElement]
 * @returns {string}
 */
export function getCssVar(name, target = document.documentElement) {
  const property = name.startsWith('--') ? name : `--${name}`;
  return getComputedStyle(target).getPropertyValue(property).trim();
}

/** @type {number} */
let scrollLockCount = 0;

export function lockScroll() {
  scrollLockCount += 1;
  if (scrollLockCount > 1) return;

  const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

  document.documentElement.style.setProperty('--scrollbar-width', `${scrollbarWidth}px`);
  document.documentElement.classList.add('scroll-locked');

  document.querySelector('smooth-scrollbar')?.stop?.();
}

export function unlockScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount > 0) return;

  document.documentElement.classList.remove('scroll-locked');
  document.documentElement.style.removeProperty('--scrollbar-width');

  document.querySelector('smooth-scrollbar')?.start?.();
}

/** @returns {boolean} True while at least one overlay holds a scroll lock. */
export function isScrollLocked() {
  return scrollLockCount > 0;
}

const DISCLOSURE_FALLBACK = 600;

const REVEAL_MAX_FRAMES = 6;

/**
 * @param {HTMLDetailsElement} details
 * @returns {HTMLElement|null}
 */
export function panelOf(details) {
  return details.querySelector(':scope > [data-nav-panel], :scope > [data-mobile-panel]');
}

/**
 * @param {HTMLElement|null} panel
 * @param {'open'|'close'} direction
 */
export function measurePanel(panel, direction) {
  if (!panel || !panel.hasAttribute('data-mobile-panel')) return;

  if (direction === 'close') {
    panel.style.blockSize = `${panel.scrollHeight}px`;
    void panel.offsetHeight;
    panel.style.blockSize = '0px';
    return;
  }

  panel.style.blockSize = '0px';
  void panel.offsetHeight;
  panel.style.blockSize = `${panel.scrollHeight}px`;

  panel.addEventListener(
    'transitionend',
    (event) => {
      if (event.propertyName !== 'block-size' && event.propertyName !== 'height') return;
      panel.style.blockSize = 'auto';
    },
    { once: true }
  );
}

/** @param {HTMLDetailsElement} details */
export function settleDisclosure(details) {
  if (prefersReducedMotion()) {
    details.setAttribute('data-settled', '');
    return;
  }

  const panel = panelOf(details);
  const inner = panel?.querySelector(':scope > .nav__panel-inner, :scope > .drawer-nav__panel-inner');

  /** @param {TransitionEvent} [event] */
  const done = (event) => {
    if (event && event.target !== inner) return;
    if (event && event.propertyName !== 'transform') return;

    inner?.removeEventListener('transitionend', done);
    clearTimeout(Number(details.dataset.settleTimer));

    if (details.dataset.state !== 'open') return;
    details.setAttribute('data-settled', '');
  };

  inner?.addEventListener('transitionend', done);

  details.dataset.settleTimer = String(window.setTimeout(done, DISCLOSURE_FALLBACK));
}

/** @param {HTMLDetailsElement} details */
export function openDisclosure(details) {
  if (details.dataset.state === 'open') return;

  clearTimeout(Number(details.dataset.closeTimer));
  details.dataset.state = 'open';
  details.open = true;

  const summary = details.querySelector('[data-nav-summary], summary');
  summary?.setAttribute('aria-expanded', 'true');

  const panel = panelOf(details);
  let lastHeight = -1;
  let frames = 0;

  const reveal = () => {
    if (details.dataset.state !== 'open') return;

    details.setAttribute('data-open', '');
    measurePanel(panel, 'open');
    settleDisclosure(details);
  };

  const settleHeight = () => {
    if (details.dataset.state !== 'open') return;

    const height = panel ? panel.scrollHeight : 0;

    if (height === lastHeight || frames >= REVEAL_MAX_FRAMES) {
      reveal();
      return;
    }

    lastHeight = height;
    frames += 1;
    requestAnimationFrame(settleHeight);
  };

  requestAnimationFrame(settleHeight);
}

/** @param {HTMLDetailsElement} details */
export function closeDisclosure(details) {
  if (!details.open || details.dataset.state === 'closed') return;

  details.dataset.state = 'closed';
  clearTimeout(Number(details.dataset.settleTimer));

  details.removeAttribute('data-settled');
  details.removeAttribute('data-open');
  measurePanel(panelOf(details), 'close');

  const summary = details.querySelector('[data-nav-summary], summary');
  summary?.setAttribute('aria-expanded', 'false');

  const finish = () => {
    clearTimeout(Number(details.dataset.closeTimer));
    if (details.dataset.state !== 'closed') return;
    details.open = false;
    delete details.dataset.state;
  };

  if (prefersReducedMotion()) {
    finish();
    return;
  }

  const panel = panelOf(details);
  const inner = panel?.querySelector(':scope > .nav__panel-inner, :scope > .drawer-nav__panel-inner');
  const watched = inner ?? panel;

  /** @param {TransitionEvent} event */
  const onEnd = (event) => {
    if (event.target !== watched) return;
    if (event.propertyName !== 'transform') return;

    watched?.removeEventListener('transitionend', onEnd);
    finish();
  };

  watched?.addEventListener('transitionend', onEnd);

  details.dataset.closeTimer = String(window.setTimeout(finish, DISCLOSURE_FALLBACK));
}
