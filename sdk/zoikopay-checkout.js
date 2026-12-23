/**
 * Zoiko Pay Checkout Browser SDK (v1, SANDBOX / Reusable Merchant Button).
 *
 * Security rule: NEVER include or pass `sk_test_` or `sk_live_` secret keys in browser code.
 * The `createSession` callback MUST call your merchant backend endpoint, which then calls
 * `POST /api/v1/checkout/sessions` with your server secret key.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ZoikoPayCheckout = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  function isSafeCheckoutUrl(raw) {
    try {
      var u = new URL(String(raw));
      if (u.protocol === 'https:') return true;
      var host = u.hostname.toLowerCase();
      return u.protocol === 'http:' && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]');
    } catch (_e) {
      return false;
    }
  }

  function injectStyles() {
    if (typeof document === 'undefined' || document.getElementById('zoikopay-sdk-styles')) return;
    var style = document.createElement('style');
    style.id = 'zoikopay-sdk-styles';
    style.textContent = [
      '.zp-pay-wrap{display:inline-flex;flex-direction:column;gap:8px;max-width:100%;font-family:system-ui,-apple-system,sans-serif}',
      '.zp-pay-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:44px;padding:12px 20px;border:none;border-radius:8px;background:#0f766e;color:#fff;font-size:15px;font-weight:600;cursor:pointer;width:100%;transition:opacity .15s ease}',
      '.zp-pay-btn:disabled{opacity:.65;cursor:not-allowed}',
      '.zp-pay-error{font-size:13px;color:#b91c1c;background:#fef2f2;border:1px solid #fecaca;padding:8px 10px;border-radius:6px}',
      '@media(min-width:480px){.zp-pay-btn{width:auto;min-width:220px}}',
    ].join('');
    document.head.appendChild(style);
  }

  function mountButton(selectorOrEl, options) {
    if (typeof document === 'undefined') throw new Error('DOM environment required');
    var container = typeof selectorOrEl === 'string' ? document.querySelector(selectorOrEl) : selectorOrEl;
    if (!container) throw new Error('ZoikoPay target element not found');
    if (!options || typeof options.createSession !== 'function') {
      throw new Error('options.createSession() calling your merchant backend is required');
    }

    injectStyles();
    container.innerHTML = '';

    var wrap = document.createElement('div');
    wrap.className = 'zp-pay-wrap';

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zp-pay-btn';
    var defaultLabel = options.label || 'Pay with Zoiko Pay';
    btn.textContent = defaultLabel;

    var errBox = document.createElement('div');
    errBox.className = 'zp-pay-error';
    errBox.setAttribute('role', 'alert');
    errBox.hidden = true;

    wrap.appendChild(btn);
    wrap.appendChild(errBox);
    container.appendChild(wrap);

    function startCheckout() {
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
      btn.textContent = options.loadingLabel || 'Opening Zoiko Pay…';
      errBox.hidden = true;
      errBox.textContent = '';

      Promise.resolve()
        .then(function () { return options.createSession(); })
        .then(function (payload) {
          var url = (payload && (payload.checkoutUrl || payload.url || (payload.data && payload.data.checkoutUrl))) || '';
          if (!isSafeCheckoutUrl(url)) {
            throw new Error('Invalid or insecure checkout URL returned by backend.');
          }
          if (typeof options.onRedirect === 'function') {
            options.onRedirect(url, payload);
          } else {
            window.location.assign(url);
          }
        })
        .catch(function (err) {
          btn.disabled = false;
          btn.removeAttribute('aria-busy');
          btn.textContent = options.retryLabel || 'Retry ' + defaultLabel;
          errBox.textContent = (err && err.message) || 'Could not start checkout. Please try again.';
          errBox.hidden = false;
        });
    }

    btn.addEventListener('click', startCheckout);
    return {
      retry: startCheckout,
      destroy: function () { container.innerHTML = ''; },
    };
  }

  return { mountButton: mountButton, isSafeCheckoutUrl: isSafeCheckoutUrl };
});
