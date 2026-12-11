/*
 * Zoiko Pay login theme (Keycloak). Progressive enhancement only: every form
 * works without this script. It never reads, stores or sends a password or a
 * token; "Remember my email" keeps the email only, in this browser.
 * ADR 0008, OPEN_QUESTIONS Q41.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "zp.remembered-email";

  function each(list, fn) {
    for (var i = 0; i < list.length; i++) fn(list[i]);
  }

  // Storage may be blocked (private mode, policy): sign-in must still work.
  function readRemembered() {
    try {
      return window.localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return null;
    }
  }

  function writeRemembered(email) {
    try {
      if (email) window.localStorage.setItem(STORAGE_KEY, email);
      else window.localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      /* storage blocked: nothing to remember */
    }
  }

  function once(el, name) {
    var key = "data-zp-ready-" + name;
    if (el.hasAttribute(key)) return false;
    el.setAttribute(key, "");
    return true;
  }

  /* Show or hide a password. The visible text and the accessible name change together. */
  function setPasswordVisible(button, input, visible) {
    input.type = visible ? "text" : "password";
    button.setAttribute("aria-label", visible
      ? button.getAttribute("data-zp-hide-label") || "Hide password"
      : button.getAttribute("data-zp-show-label") || "Show password");
    button.textContent = visible
      ? button.getAttribute("data-zp-hide-text") || "Hide"
      : button.getAttribute("data-zp-show-text") || "Show";
  }

  function initToggle(button) {
    var input = document.getElementById(button.getAttribute("data-zp-toggle-password"));
    if (!input) return;
    button.hidden = false;
    button.addEventListener("click", function () {
      setPasswordVisible(button, input, input.type === "password");
    });
  }

  /* Any form: hide passwords again and block a second submission. */
  function initForm(form) {
    form.addEventListener("submit", function (event) {
      if (form.getAttribute("aria-busy") === "true") {
        event.preventDefault();
        return;
      }
      each(form.querySelectorAll("[data-zp-toggle-password]"), function (button) {
        var input = document.getElementById(button.getAttribute("data-zp-toggle-password"));
        if (input) setPasswordVisible(button, input, false);
      });
      form.setAttribute("aria-busy", "true");
      // Named buttons (e.g. cancel) stay enabled so their value is still sent.
      each(form.querySelectorAll('button[type="submit"]:not([name]), input[type="submit"]:not([name])'), function (button) {
        button.disabled = true;
      });
    });
  }

  /*
   * Sign in: email and password on one screen (the old console look).
   * "Remember email" needs browser storage, so it is hidden in the HTML and
   * shown here. A remembered email fills the field and the cursor goes to the
   * password. The email Keycloak sends back (after a wrong password) wins.
   */
  function initSignIn(form) {
    var username = form.querySelector("#username");
    var password = form.querySelector("#password");
    var remember = form.querySelector("#zp-remember-email");
    if (!username) return;

    each(form.querySelectorAll("[data-zp-remember]"), function (el) {
      el.hidden = false;
    });

    var remembered = readRemembered();
    if (remembered && !username.value) username.value = remembered;
    if (remember && remembered) remember.checked = true;
    if (username.value && password) password.focus();

    form.addEventListener("submit", function () {
      if (remember) writeRemembered(remember.checked ? username.value.trim() : null);
    });
  }

  /* Create account: rate the password as it is typed. */
  var LEVELS = ["", "weak", "fair", "good", "strong"];

  function initStrength(box) {
    var input = document.getElementById(box.getAttribute("data-zp-strength"));
    if (!input) return;
    var text = box.querySelector("[data-zp-strength-text]");
    var prefix = (box.getAttribute("data-zp-strength-prefix") || "Password strength:").trim() + " ";
    function update() {
      var v = input.value;
      var rules = {
        length: v.length >= 8,
        upper: /[A-Z]/.test(v),
        lower: /[a-z]/.test(v),
        digit: /[0-9]/.test(v),
        symbol: /[^A-Za-z0-9]/.test(v),
      };
      var met = 0;
      each(box.querySelectorAll("[data-zp-rule]"), function (li) {
        var ok = Boolean(rules[li.getAttribute("data-zp-rule")]);
        li.setAttribute("data-ok", ok ? "true" : "false");
      });
      for (var name in rules) if (rules[name]) met++;
      var level = !v ? 0 : met <= 2 ? 1 : met < 5 ? 2 : v.length < 12 ? 3 : 4;
      box.setAttribute("data-level", String(level));
      var label = level ? prefix + (box.getAttribute("data-zp-level-" + level) || LEVELS[level]) : "";
      // Only change the live text when the level changes, so it is not read out on every key.
      if (text && text.textContent !== label) text.textContent = label;
    }
    input.addEventListener("input", update);
    update();
  }

  function initMatch(confirm) {
    var original = document.getElementById(confirm.getAttribute("data-zp-match"));
    var scope = confirm.form || document;
    var message = scope.querySelector("[data-zp-match-message]");
    if (!original || !message) return;
    function update() {
      if (!confirm.value) {
        message.textContent = "";
        message.removeAttribute("data-ok");
        return;
      }
      var same = confirm.value === original.value;
      message.setAttribute("data-ok", same ? "true" : "false");
      message.textContent = same
        ? message.getAttribute("data-zp-match-text") || "The passwords match."
        : message.getAttribute("data-zp-mismatch-text") || "The passwords do not match.";
    }
    confirm.addEventListener("input", update);
    original.addEventListener("input", update);
  }

  /*
   * Verify your email: Keycloak first shows a "Send email" form. Press it once on load, so the person
   * lands on "We sent a verification link". No submitter is passed, so the named cancel button is not sent.
   */
  function autosend(form) {
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.submit();
  }

  function init(root) {
    var scope = root || document;
    each(scope.querySelectorAll("[data-zp-toggle-password]"), function (el) {
      if (once(el, "toggle")) initToggle(el);
    });
    each(scope.querySelectorAll("form"), function (form) {
      if (!once(form, "form")) return;
      initForm(form);
      if (form.hasAttribute("data-zp-signin")) initSignIn(form);
      if (form.hasAttribute("data-zp-autosend")) autosend(form);
    });
    each(scope.querySelectorAll("[data-zp-strength]"), function (el) {
      if (once(el, "strength")) initStrength(el);
    });
    each(scope.querySelectorAll("[data-zp-match]"), function (el) {
      if (once(el, "match")) initMatch(el);
    });
  }

  // Coming back with the browser's Back button must not leave a form stuck as busy.
  window.addEventListener("pageshow", function (event) {
    if (!event.persisted) return;
    each(document.querySelectorAll('form[aria-busy="true"]'), function (form) {
      form.removeAttribute("aria-busy");
      each(form.querySelectorAll("[type=submit]"), function (button) {
        button.disabled = false;
      });
    });
  });

  window.ZoikoPayLogin = { init: init };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      init(document);
    });
  } else {
    init(document);
  }
})();
