// Contact page: guided request form (contact.html, #contact-form).
// - Step 1 radio chips choose the request type; only the matching
//   .form-cond[data-when] group is shown and enabled (disabled fieldsets are
//   left out of validation and of the submitted data).
// - form[data-endpoint] empty  -> open a mailto: with subject and body filled in;
//   form[data-endpoint] set    -> POST JSON to it and show the result inline.
// The pure helpers (buildMailto, buildPayload) are exported for Node tests.
(function () {
  'use strict';

  var MAIL_TO = 'contact@valeriolibera.it';

  // "A che punto sei?" -> "A che punto sei" (the body adds its own ": ")
  function cleanLabel(label) {
    return String(label || '').replace(/[\s?:]+$/, '');
  }

  // msg: { type, typeLabel, typeText, subjectTag, name, email, phone, message,
  //        details: [{ name, label, value, text }], lang, hp,
  //        elapsed (ms from page load to submit) }
  function buildMailto(msg, to) {
    var subject = '[' + msg.subjectTag + '] ' + msg.name;
    var lines = [cleanLabel(msg.typeLabel) + ': ' + msg.typeText];
    (msg.details || []).forEach(function (d) {
      if (d.text) lines.push(cleanLabel(d.label) + ': ' + d.text);
    });
    lines.push('', msg.message, '', '--', msg.name, msg.email);
    if (msg.phone) lines.push(msg.phone);
    var body = lines.join('\r\n');
    return {
      subject: subject,
      body: body,
      href: 'mailto:' + (to || MAIL_TO) +
        '?subject=' + encodeURIComponent(subject) +
        '&body=' + encodeURIComponent(body)
    };
  }

  function buildPayload(msg) {
    var details = {};
    (msg.details || []).forEach(function (d) { details[d.name] = d.value; });
    return {
      type: msg.type,
      name: msg.name,
      email: msg.email,
      phone: msg.phone || '',
      message: msg.message,
      details: details,
      lang: msg.lang,
      hp: msg.hp || '',
      elapsed: msg.elapsed
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { buildMailto: buildMailto, buildPayload: buildPayload, cleanLabel: cleanLabel };
  }

  if (typeof document === 'undefined') return;

  var form = document.getElementById('contact-form');
  if (!form) return;

  var endpoint = (form.getAttribute('data-endpoint') || '').trim();
  var groups = form.querySelectorAll('.form-cond');
  var radios = form.querySelectorAll('input[name="type"]');
  var status = form.querySelector('.form-status');
  var button = form.querySelector('button[type="submit"]');
  var hint = document.getElementById('cf-hint');

  if (endpoint && hint) hint.hidden = true;

  // Fields marked data-required become required here, so that without JS
  // (all groups visible) the form does not demand every group.
  Array.prototype.forEach.call(form.querySelectorAll('[data-required]'), function (el) {
    el.required = true;
  });

  function checkedRadio() {
    return form.querySelector('input[name="type"]:checked');
  }

  function syncGroups() {
    var r = checkedRadio();
    var type = r ? r.value : '';
    Array.prototype.forEach.call(groups, function (g) {
      var on = !!type && (' ' + g.getAttribute('data-when') + ' ').indexOf(' ' + type + ' ') !== -1;
      g.hidden = !on;
      g.disabled = !on;
    });
  }

  Array.prototype.forEach.call(radios, function (r) {
    r.addEventListener('change', syncGroups);
  });
  syncGroups();

  function value(name) {
    var el = form.elements.namedItem(name);
    return el ? String(el.value || '').trim() : '';
  }

  function collect() {
    var r = checkedRadio();
    var group = form.querySelector('.form-cond[data-when~="' + r.value + '"]');
    var details = [];
    if (group) {
      Array.prototype.forEach.call(group.querySelectorAll('input, select, textarea'), function (el) {
        var v = String(el.value || '').trim();
        var text = el.tagName === 'SELECT'
          ? (v && el.selectedIndex >= 0 ? el.options[el.selectedIndex].text.trim() : '')
          : v;
        details.push({ name: el.name, label: el.getAttribute('data-label'), value: v, text: text });
      });
    }
    var label = r.parentNode.querySelector('span');
    return {
      type: r.value,
      typeLabel: form.querySelector('.form-choice').getAttribute('data-label'),
      typeText: label ? label.textContent.trim() : r.value,
      subjectTag: r.getAttribute('data-subject') || r.value,
      name: value('name'),
      email: value('email'),
      phone: value('phone'),
      message: value('message'),
      details: details,
      lang: document.documentElement.getAttribute('lang') || '',
      hp: value('website'),
      elapsed: Math.round(performance.now())
    };
  }

  function say(key) {
    status.textContent = key ? status.getAttribute('data-' + key) : '';
    status.className = 'form-status' + (key ? ' is-' + key : '');
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    say('');
    if (!form.reportValidity()) return;

    var msg = collect();
    if (msg.hp) return; // honeypot filled: a bot, do nothing

    if (!endpoint) {
      window.location.href = buildMailto(msg).href;
      return;
    }

    button.disabled = true;
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify(buildPayload(msg))
    }).then(function (res) {
      if (res.status === 429) {
        say('limited'); // the form keeps its content
        return;
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      form.reset();
      syncGroups();
      say('sent');
    }).catch(function () {
      say('failed');
    }).then(function () {
      button.disabled = false;
    });
  });
})();
