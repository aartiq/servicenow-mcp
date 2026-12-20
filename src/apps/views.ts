/**
 * HTML for the NowAIKit MCP App views. Each view is one self-contained HTML5 document (inline CSS and
 * JS only), so it renders under the host's default CSP with no network access of its own.
 */
import { BRIDGE_JS, BASE_CSS } from './bridge.js';

/** Field rendering, value tracking, validation and declarative UI policies. */
const FIELDS_JS = String.raw`
(function () {
  var NK = window.NK, el = NK.el;

  /**
   * Form state: values, nodes and the effective visible/mandatory/readOnly flags per field.
   * opts.prefix keeps element ids unique (multi-row set rows); opts.context seeds values of fields the
   * form doesn't show but policies test.
   */
  NK.createForm = function (fields, policies, opts) {
    opts = opts || {};
    var st = { fields: {}, order: [], values: {}, display: {}, nodes: {}, inputs: {}, sync: {}, rows: {}, eff: {}, base: {},
      policies: policies || [], last: [], dirty: false, locked: false, prefix: opts.prefix || '', listeners: [] };
    function walk(list) {
      list.forEach(function (f) { st.fields[f.name] = f; st.order.push(f.name); if (f.children && f.kind !== 'multirow') walk(f.children); });
    }
    walk(fields);
    var ctx = opts.context || {};
    for (var k in ctx) if (!st.fields[k] && ctx[k] != null) st.values[k] = String(ctx[k]);
    st.order.forEach(function (n) {
      var f = st.fields[n];
      st.base[n] = { visible: !f.hidden, mandatory: !!f.mandatory, readOnly: !!f.readOnly };
      if (f.value != null) st.values[n] = String(f.value);
      if (f.displayValue != null) st.display[n] = String(f.displayValue);
    });
    st.onChange = function (fn) { st.listeners.push(fn); };
    st.changed = function (name) { st.dirty = true; NK.applyPolicies(st); refreshDependents(st, name); st.listeners.forEach(function (fn) { fn(name); }); };
    return st;
  };

  NK.renderFields = function (container, fields, st) {
    fields.forEach(function (f) { container.appendChild(renderField(f, st)); });
    NK.applyPolicies(st);
    st.order.forEach(function (n) { refreshDependents(st, n); });
  };

  function choiceOptions(f, st, select) {
    var current = st.values[f.name] || '';
    select.innerHTML = '';
    var list = (f.choices || []).filter(function (c) {
      if (!f.dependentOn || c.dependentValue == null || c.dependentValue === '') return true;
      return c.dependentValue === (st.values[f.dependentOn] || '');
    });
    var hasNone = list.some(function (c) { return c.value === ''; });
    if (!hasNone && !(f.noNone && current)) select.appendChild(el('option', { value: '' }, '-- None --'));
    var found = false;
    list.forEach(function (c) {
      var o = el('option', { value: c.value }, c.label);
      if (c.value === current) { o.selected = true; found = true; }
      select.appendChild(o);
    });
    if (!found && current) {
      select.appendChild(el('option', { value: current, selected: true }, st.display[f.name] || current));
    }
  }

  function refreshDependents(st, changedName) {
    st.order.forEach(function (n) {
      var f = st.fields[n];
      if (f.dependentOn === changedName && st.inputs[n] && st.inputs[n].tagName === 'SELECT') choiceOptions(f, st, st.inputs[n]);
    });
  }

  /** The field's own error line (not one inside a multi-row set row). */
  function ownError(w) {
    for (var i = 0; i < w.children.length; i++) if (w.children[i].classList.contains('err')) return w.children[i];
    return null;
  }

  function setVal(st, name, value, display) {
    st.values[name] = value;
    if (display !== undefined) st.display[name] = display;
    var w = st.nodes[name];
    if (w) { w.classList.remove('invalid'); var e = ownError(w); if (e) e.remove(); }
    st.changed(name);
  }

  function lookup(f, term) {
    return NK.callTool('app_lookup_reference', { table: f.reference, term: term, qualifier: f.refQualifier || '' })
      .then(function (r) { return (r && r.results) || []; });
  }

  /** Typeahead used by reference (single) and list (multi) fields. */
  function typeahead(f, st, id, onPick) {
    var box = el('div', { className: 'ref' });
    var input = el('input', { type: 'text', id: id, autocomplete: 'off', placeholder: 'Search ' + (f.label || f.reference || '').toLowerCase() });
    var list = el('div', { className: 'ref-list' });
    list.style.display = 'none';
    var timer = null, seq = 0;
    input.addEventListener('input', function () {
      if (f.kind === 'reference') { st.values[f.name] = ''; st.display[f.name] = ''; }
      clearTimeout(timer);
      var term = input.value.trim();
      if (term.length < 2) { list.style.display = 'none'; return; }
      timer = setTimeout(function () {
        var my = ++seq;
        lookup(f, term).then(function (rows) {
          if (my !== seq) return;
          list.innerHTML = '';
          if (!rows.length) list.appendChild(el('div', { className: 'muted' }, 'No matches'));
          rows.forEach(function (r) {
            list.appendChild(el('div', { onmousedown: function (ev) { ev.preventDefault(); list.style.display = 'none'; onPick(r, input); } },
              r.display, r.secondary ? el('span', { className: 'meta' }, '  ' + r.secondary) : null));
          });
          list.style.display = 'block';
        }).catch(function (err) { list.innerHTML = ''; list.appendChild(el('div', { className: 'err' }, err.message)); list.style.display = 'block'; });
      }, 250);
    });
    input.addEventListener('blur', function () { setTimeout(function () { list.style.display = 'none'; }, 150); });
    box.appendChild(input); box.appendChild(list);
    return { box: box, input: input };
  }

  function parseRows(v) {
    if (!v) return [];
    try { var a = JSON.parse(v); return Array.isArray(a) ? a.filter(function (r) { return r && typeof r === 'object'; }) : []; } catch (_) { return []; }
  }

  /** Multi-row variable set: a table of rows, each row a small form of the set's columns. */
  function renderMultiRow(f, st) {
    var wrap = el('div', { className: 'field mrvs' });
    st.nodes[f.name] = wrap;
    wrap.appendChild(el('div', { className: 'lbl lbltext', text: f.label }));
    if (f.help) wrap.appendChild(el('div', { className: 'help', text: f.help }));
    var cols = f.children || [];
    var head = el('tr');
    cols.forEach(function (c) { head.appendChild(el('th', { className: c.mandatory ? 'req' : null, text: c.label })); });
    head.appendChild(el('th'));
    var tbody = el('tbody');
    var table = el('table', null, el('thead', null, head), tbody);
    var empty = el('div', { className: 'muted', text: 'No rows yet.' });
    var add = el('button', { type: 'button', className: 'add-row' }, 'Add row');
    var rows = st.rows[f.name] = [];
    var seq = 0;
    function data() {
      return rows.map(function (r) {
        var o = {};
        cols.forEach(function (c) { if (c.kind !== 'unsupported') o[c.name] = r.st.values[c.name] == null ? '' : String(r.st.values[c.name]); });
        return o;
      });
    }
    function refresh() {
      empty.style.display = rows.length ? 'none' : '';
      table.style.display = rows.length ? '' : 'none';
      var e = st.eff[f.name];
      add.disabled = rows.length >= (f.maxRows || 50) || !!(e && e.readOnly);
    }
    function update() {
      refresh();
      setVal(st, f.name, rows.length ? JSON.stringify(data()) : '');
    }
    function addRow(values) {
      var n = ++seq;
      var childFields = cols.map(function (c) {
        var copy = {};
        for (var k in c) copy[k] = c[k];
        if (values[c.name] !== undefined) { copy.value = String(values[c.name]); delete copy.displayValue; }
        return copy;
      });
      var rs = NK.createForm(childFields, [], { prefix: f.name + '_' + n + '_' });
      rs.locked = !!(st.eff[f.name] && st.eff[f.name].readOnly);
      var tr = el('tr');
      childFields.forEach(function (c) { tr.appendChild(el('td', null, renderField(c, rs))); });
      var rm = el('button', { type: 'button', className: 'danger', title: 'Remove this row' }, 'Remove');
      tr.appendChild(el('td', null, rm));
      var row = { st: rs, tr: tr };
      rm.addEventListener('click', function () { rows.splice(rows.indexOf(row), 1); tr.remove(); update(); });
      rs.onChange(function () { update(); });
      rows.push(row);
      tbody.appendChild(tr);
      NK.applyPolicies(rs);
      rs.order.forEach(function (x) { refreshDependents(rs, x); });
    }
    add.addEventListener('click', function () { addRow({}); update(); });
    st.sync[f.name] = function () {
      rows.forEach(function (r) { r.tr.remove(); });
      rows.length = 0;
      parseRows(st.values[f.name]).forEach(addRow);
      refresh();
    };
    parseRows(st.values[f.name]).forEach(addRow);
    st.inputs[f.name] = add;
    wrap.appendChild(el('div', { className: 'mrvs-scroll' }, table));
    wrap.appendChild(empty);
    wrap.appendChild(el('div', { className: 'row' }, add));
    refresh();
    return wrap;
  }

  function renderField(f, st) {
    var wrap;
    if (f.kind === 'container') {
      wrap = f.label ? el('fieldset', null, el('legend', { text: f.label })) : el('div');
      (f.children || []).forEach(function (c) { wrap.appendChild(renderField(c, st)); });
      st.nodes[f.name] = wrap;
      return wrap;
    }
    if (f.kind === 'multirow') return renderMultiRow(f, st);
    if (f.kind === 'label') {
      wrap = el('div', { className: 'field' }, el('div', { className: 'lbl', text: f.label }));
      st.nodes[f.name] = wrap;
      return wrap;
    }
    var id = 'f_' + (st.prefix + f.name).replace(/[^a-zA-Z0-9_]/g, '_');
    wrap = el('div', { className: 'field' });
    st.nodes[f.name] = wrap;
    var labelEl = el('label', { 'for': id, text: f.label });
    var control;

    if (f.kind === 'unsupported') {
      wrap.appendChild(el('div', { className: 'lbl', text: f.label }));
      wrap.appendChild(el('div', { className: 'help', text: 'This ' + (f.typeLabel || 'field') + ' field can only be filled in in ServiceNow.' }));
      return wrap;
    }
    if (f.kind === 'checkbox') {
      control = el('input', { type: 'checkbox', id: id });
      control.checked = st.values[f.name] === 'true';
      control.addEventListener('change', function () { setVal(st, f.name, control.checked ? 'true' : 'false'); });
      wrap.appendChild(el('div', { className: 'opts' }, el('label', null, control, el('span', { className: 'lbltext', text: f.label }))));
      st.inputs[f.name] = control;
      st.sync[f.name] = function () { control.checked = st.values[f.name] === 'true'; };
      if (f.help) wrap.appendChild(el('div', { className: 'help', text: f.help }));
      return wrap;
    }
    wrap.appendChild(labelEl);
    if (f.kind === 'select') {
      control = el('select', { id: id });
      choiceOptions(f, st, control);
      control.addEventListener('change', function () { setVal(st, f.name, control.value, control.options[control.selectedIndex].text); });
      st.sync[f.name] = function () { choiceOptions(f, st, control); };
    } else if (f.kind === 'radio') {
      control = el('div', { className: 'opts', role: 'radiogroup', id: id });
      var radios = [];
      (f.choices || []).forEach(function (c) {
        var r = el('input', { type: 'radio', name: id, value: c.value });
        r.checked = st.values[f.name] === c.value;
        r.addEventListener('change', function () { if (r.checked) setVal(st, f.name, c.value, c.label); });
        radios.push(r);
        control.appendChild(el('label', null, r, c.label));
      });
      st.sync[f.name] = function () { radios.forEach(function (r) { r.checked = st.values[f.name] === r.value; }); };
    } else if (f.kind === 'reference') {
      var ta = typeahead(f, st, id, function (r, input) { input.value = r.display; setVal(st, f.name, r.sys_id, r.display); });
      ta.input.value = st.display[f.name] || '';
      control = ta.box;
      st.inputs[f.name] = ta.input;
      st.sync[f.name] = function () { ta.input.value = st.display[f.name] || st.values[f.name] || ''; };
    } else if (f.kind === 'list') {
      var chips = el('div', { className: 'chips' });
      var ids = [], names = [];
      var load = function () {
        ids = (st.values[f.name] || '').split(',').filter(Boolean);
        names = st.display[f.name] ? st.display[f.name].split(',').map(function (s) { return s.trim(); }) : ids.slice();
      };
      var draw = function () {
        chips.innerHTML = '';
        ids.forEach(function (sid, i) {
          chips.appendChild(el('span', null, names[i] || sid, el('button', { type: 'button', title: 'Remove', onclick: function () {
            ids.splice(i, 1); names.splice(i, 1); draw(); setVal(st, f.name, ids.join(','), names.join(', '));
          } }, 'x')));
        });
      };
      var tl = typeahead(f, st, id, function (r, input) {
        input.value = '';
        if (ids.indexOf(r.sys_id) === -1) { ids.push(r.sys_id); names.push(r.display); draw(); setVal(st, f.name, ids.join(','), names.join(', ')); }
      });
      load(); draw();
      control = el('div', null, tl.box, chips);
      st.inputs[f.name] = tl.input;
      st.sync[f.name] = function () { load(); draw(); };
    } else {
      var types = { textarea: null, email: 'email', url: 'url', number: 'number', date: 'date', datetime: 'datetime-local', password: 'password' };
      control = f.kind === 'textarea' ? el('textarea', { id: id }) : el('input', { type: types[f.kind] || 'text', id: id });
      if (f.maxLength) control.setAttribute('maxlength', String(f.maxLength));
      var show = function () {
        var v = st.values[f.name] || '';
        if (f.kind === 'datetime' && v) v = v.replace(' ', 'T').slice(0, 16);
        control.value = v;
      };
      show();
      st.sync[f.name] = show;
      control.addEventListener('input', function () {
        var val = control.value;
        if (f.kind === 'datetime' && val) val = val.replace('T', ' ') + (val.length === 16 ? ':00' : '');
        setVal(st, f.name, val);
      });
    }
    if (!st.inputs[f.name]) st.inputs[f.name] = control;
    wrap.appendChild(control);
    if (f.help) wrap.appendChild(el('div', { className: 'help', text: f.help }));
    return wrap;
  }

  // ─── UI policies (declarative part only; scripts can't run in the sandbox) ───
  function test(c, st) {
    var v = st.values[c.field] == null ? '' : String(st.values[c.field]);
    var x = c.value == null ? '' : String(c.value);
    var lv = v.toLowerCase(), lx = x.toLowerCase();
    var list = x.split(',').map(function (s) { return s.trim(); });
    switch (c.oper) {
      case '=': return v === x;
      case '!=': return v !== x;
      case 'ISEMPTY': return v === '';
      case 'ISNOTEMPTY': return v !== '';
      case 'LIKE': return lv.indexOf(lx) !== -1;
      case 'NOT LIKE': return lv.indexOf(lx) === -1;
      case 'STARTSWITH': return lv.indexOf(lx) === 0;
      case 'ENDSWITH': return lx === '' || lv.slice(-lx.length) === lx;
      case 'IN': return list.indexOf(v) !== -1;
      case 'NOT IN': return list.indexOf(v) === -1;
      case '<': return parseFloat(v) < parseFloat(x);
      case '<=': return parseFloat(v) <= parseFloat(x);
      case '>': return parseFloat(v) > parseFloat(x);
      case '>=': return parseFloat(v) >= parseFloat(x);
      case 'ANYTHING': return true;
      default: return false;
    }
  }
  /** Encoded-query semantics: ^NQ splits OR'd queries; within a query ^OR binds tighter than AND. */
  function evaluate(conds, st) {
    if (!conds.length) return true;
    var queries = [[]];
    conds.forEach(function (c) {
      if (c.newQuery && queries[queries.length - 1].length) queries.push([]);
      var q = queries[queries.length - 1];
      if (c.or && q.length) q[q.length - 1].push(c); else q.push([c]);
    });
    return queries.some(function (q) {
      return q.every(function (group) { return group.some(function (c) { return test(c, st); }); });
    });
  }
  NK.evaluateConditions = evaluate;

  /**
   * Apply every policy in order (later ones win). Visibility, mandatory and read-only follow the conditions
   * continuously; "clear" and "set value" actions fire once, when a policy starts to apply, like an onChange
   * script. Policies with onLoad === false wait for the first change.
   */
  NK.applyPolicies = function (st, depth) {
    depth = depth || 0;
    var eff = {}, touched = [];
    st.order.forEach(function (n) { var b = st.base[n]; eff[n] = { visible: b.visible, mandatory: b.mandatory, readOnly: b.readOnly }; });
    st.policies.forEach(function (p, i) {
      var ok = evaluate(p.conditions || [], st);
      if (p.onLoad === false && !st.dirty) { st.last[i] = ok; return; }
      var starts = ok && !st.last[i];
      st.last[i] = ok;
      if (!ok && !p.reverse) return;
      (p.actions || []).forEach(function (a) {
        var e = eff[a.field];
        if (!e) return;
        if (a.visible !== undefined) e.visible = ok ? a.visible : !a.visible;
        // "Reverse if false" flips each action, as ServiceNow does.
        if (a.mandatory !== undefined) e.mandatory = ok ? a.mandatory : !a.mandatory;
        if (a.readOnly !== undefined) e.readOnly = ok ? a.readOnly : !a.readOnly;
        if (!starts) return;
        if (a.cleared && st.values[a.field]) { st.values[a.field] = ''; st.display[a.field] = ''; touched.push(a.field); }
        if (a.value !== undefined && a.value !== null && st.values[a.field] !== String(a.value)) {
          st.values[a.field] = String(a.value);
          st.display[a.field] = a.displayValue != null ? String(a.displayValue) : String(a.value);
          touched.push(a.field);
        }
      });
    });
    st.eff = eff;
    st.order.forEach(function (n) {
      var w = st.nodes[n], e = eff[n];
      if (!w) return;
      w.style.display = e.visible ? '' : 'none';
      var lab = w.querySelector('label[for], .lbltext');
      if (lab) lab.classList.toggle('req', !!e.mandatory);
      if (st.inputs[n]) {
        var ro = !!e.readOnly || st.locked;
        var all = w.querySelectorAll('input, select, textarea, button');
        for (var i = 0; i < all.length; i++) all[i].disabled = ro;
      }
      // Multi-row rows follow the set's read-only state but keep their own column rules.
      (st.rows[n] || []).forEach(function (r) { r.st.locked = !!e.readOnly || st.locked; NK.applyPolicies(r.st); });
      if (st.rows[n] && st.inputs[n]) st.inputs[n].disabled = !!e.readOnly || st.locked || st.rows[n].length >= (st.fields[n].maxRows || 50);
    });
    touched.forEach(function (n) { if (st.sync[n]) st.sync[n](); refreshDependents(st, n); });
    if (touched.length && depth < 4) NK.applyPolicies(st, depth + 1);
  };

  /** Mandatory check over visible fields (and every multi-row set row). Marks invalid fields and returns their labels. */
  NK.validate = function (st) {
    var missing = [];
    st.order.forEach(function (n) {
      var f = st.fields[n], e = st.eff[n], w = st.nodes[n];
      if (!e || !w || f.kind === 'container' || f.kind === 'label' || f.kind === 'unsupported') return;
      var hidden = !e.visible || (w.offsetParent === null && w.style.display === 'none');
      var old = ownError(w); if (old) old.remove();
      w.classList.remove('invalid');
      if (f.kind === 'multirow') {
        if (hidden) return;
        var rows = st.rows[n] || [];
        if (e.mandatory && !rows.length) {
          missing.push(f.label);
          w.classList.add('invalid');
          w.appendChild(el('div', { className: 'err', text: 'Add at least one row' }));
        }
        rows.forEach(function (r, i) {
          NK.validate(r.st).forEach(function (lab) { missing.push(f.label + ' row ' + (i + 1) + ': ' + lab); });
        });
        return;
      }
      var empty = !st.values[n] || (f.kind === 'checkbox' && st.values[n] !== 'true');
      if (e.mandatory && !hidden && empty) {
        missing.push(f.label);
        w.classList.add('invalid');
        w.appendChild(el('div', { className: 'err', text: 'Required' }));
      }
    });
    return missing;
  };

  /** Values of visible, non-empty fields. */
  NK.collect = function (st, onlyChanged) {
    var out = {};
    st.order.forEach(function (n) {
      var f = st.fields[n], e = st.eff[n];
      if (!e || !e.visible || f.kind === 'container' || f.kind === 'label' || f.kind === 'unsupported') return;
      var v = st.values[n];
      if (onlyChanged) { if ((v || '') !== (f.value || '')) out[n] = v || ''; }
      else if (v !== undefined && v !== '') out[n] = v;
    });
    return out;
  };
})();
`;

const CATALOG_JS = String.raw`
(function () {
  var NK = window.NK, el = NK.el;
  NK.start('NowAIKit catalog form', function (d) {
    var root = document.getElementById('app');
    if (!d || d.error) return NK.fail((d && d.error) || 'Could not load this catalog item.');
    root.innerHTML = '';
    var item = d.item || {};
    root.appendChild(el('h1', { text: item.name || 'Catalog request' }));
    var sub = [item.short_description, item.price && item.show_price !== false ? item.price : ''].filter(Boolean).join('  ·  ');
    if (sub) root.appendChild(el('p', { className: 'sub', text: sub }));
    var desc = NK.plain(item.description);
    if (desc && desc !== item.short_description) root.appendChild(el('details', { className: 'field' }, el('summary', { className: 'muted', text: 'About this item' }), el('p', { text: desc })));
    (d.notes || []).forEach(function (n) { root.appendChild(el('div', { className: 'banner', text: n })); });

    var st = NK.createForm(d.fields || [], d.policies || []);
    // Restore what the user had typed before the host hid this view (ext-apps 2.2.0 view state).
    // Password fields are never saved, so never restored.
    var saved = NK.viewState;
    if (saved && saved.item === item.sys_id && saved.values) {
      for (var n in saved.values) {
        if (st.fields[n] && st.fields[n].kind !== 'password') {
          st.values[n] = String(saved.values[n]);
          if (saved.display && saved.display[n] != null) st.display[n] = String(saved.display[n]);
        }
      }
    }
    var form = el('form', { novalidate: true });
    NK.renderFields(form, d.fields || [], st);
    var qty = null;
    if (item.show_quantity) {
      qty = el('input', { type: 'number', min: '1', value: String((saved && saved.item === item.sys_id && saved.quantity) || 1), id: 'nk_qty' });
      form.appendChild(el('div', { className: 'field' }, el('label', { 'for': 'nk_qty', text: 'Quantity' }), qty));
    }
    function saveState() {
      var values = {}, display = {};
      for (var k in st.values) if (st.fields[k] && st.fields[k].kind !== 'password') { values[k] = st.values[k]; if (st.display[k]) display[k] = st.display[k]; }
      NK.saveViewState({ item: item.sys_id, values: values, display: display, quantity: qty ? Number(qty.value) || 1 : 1 });
    }
    st.onChange(saveState);
    if (qty) qty.addEventListener('input', saveState);
    var status = el('div');
    var submit = el('button', { type: 'submit', className: 'primary' }, 'Submit request');
    var actions = el('div', { className: 'actions' }, submit);
    if (d.item_url) actions.appendChild(el('button', { type: 'button', onclick: function () { NK.openLink(d.item_url); } }, 'Open in ServiceNow'));
    form.appendChild(actions);
    form.appendChild(status);
    root.appendChild(form);

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      status.innerHTML = '';
      var missing = NK.validate(st);
      if (missing.length) { status.appendChild(el('div', { className: 'banner error', text: 'Please fill in: ' + missing.join(', ') })); return; }
      submit.disabled = true; submit.textContent = 'Submitting...';
      NK.callTool('app_submit_catalog_form', { item_sys_id: item.sys_id, variables: NK.collect(st), quantity: qty ? Number(qty.value) || 1 : 1 })
        .then(function (r) {
          form.style.display = 'none';
          NK.saveViewState(null);
          var num = r.request_number || r.number || '';
          var done = el('div', { className: 'banner ok' }, 'Submitted' + (num ? ': ' + num : '') + '.');
          root.appendChild(done);
          if (r.request_url) root.appendChild(el('div', { className: 'actions' }, el('button', { type: 'button', onclick: function () { NK.openLink(r.request_url); } }, 'View request')));
          NK.sendMessage('I submitted the "' + (item.name || 'catalog') + '" request' + (num ? ' (' + num + ')' : '') + ' using the form.');
        })
        .catch(function (err) {
          submit.disabled = false; submit.textContent = 'Submit request';
          status.appendChild(el('div', { className: 'banner error', text: err.message }));
        });
    });
  });
})();
`;

/**
 * Record form rendering, shared by the record form view and the workspace (which opens rows in it).
 * NK.renderRecord(root, data, { onBack }) draws the form for an open_record_form result.
 */
const RECORD_RENDER_JS = String.raw`
(function () {
  var NK = window.NK, el = NK.el;
  NK.renderRecord = function (root, d, opts) {
    opts = opts || {};
    root.innerHTML = '';
    if (opts.onBack) root.appendChild(el('div', { className: 'actions top' }, el('button', { type: 'button', onclick: opts.onBack }, 'Back to list')));
    var isNew = !d.sys_id;
    root.appendChild(el('h1', { text: (isNew ? 'New ' : '') + (d.table_label || d.table) + (d.number ? ' ' + d.number : '') }));
    if (d.subtitle) root.appendChild(el('p', { className: 'sub', text: d.subtitle }));
    (d.notes || []).forEach(function (n) { root.appendChild(el('div', { className: 'banner', text: n })); });
    var st = NK.createForm(d.fields || [], d.policies || [], { context: d.context || {} });
    var form = el('form', { novalidate: true });
    NK.renderFields(form, d.fields || [], st);
    var status = el('div');
    var save = el('button', { type: 'submit', className: 'primary' }, isNew ? 'Create' : 'Save');
    var actions = el('div', { className: 'actions' }, save);
    if (d.record_url) actions.appendChild(el('button', { type: 'button', onclick: function () { NK.openLink(d.record_url); } }, 'Open in ServiceNow'));
    form.appendChild(actions); form.appendChild(status);
    root.appendChild(form);
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      status.innerHTML = '';
      var missing = NK.validate(st);
      if (missing.length) { status.appendChild(el('div', { className: 'banner error', text: 'Please fill in: ' + missing.join(', ') })); return; }
      var values = NK.collect(st, !isNew);
      if (!isNew && !Object.keys(values).length) { status.appendChild(el('div', { className: 'banner', text: 'Nothing has changed.' })); return; }
      save.disabled = true;
      NK.callTool('app_save_record', { table: d.table, sys_id: d.sys_id || '', values: values })
        .then(function (r) {
          save.disabled = false;
          Object.keys(values).forEach(function (k) { if (st.fields[k]) st.fields[k].value = values[k]; });
          var label = r.number || r.sys_id || '';
          status.appendChild(el('div', { className: 'banner ok', text: (isNew ? 'Created ' : 'Saved ') + label + '.' }));
          if (isNew) { d.sys_id = r.sys_id; save.textContent = 'Save'; isNew = false; }
          NK.sendMessage((r.created ? 'I created ' : 'I updated ') + (d.table_label || d.table) + ' ' + label + ' using the form. Changed fields: ' + Object.keys(values).join(', ') + '.');
        })
        .catch(function (err) { save.disabled = false; status.appendChild(el('div', { className: 'banner error', text: err.message })); });
    });
  };
})();
`;

const RECORD_JS = String.raw`
(function () {
  var NK = window.NK;
  NK.start('NowAIKit record form', function (d) {
    var root = document.getElementById('app');
    if (!d || d.error) return NK.fail((d && d.error) || 'Could not load this form.');
    NK.renderRecord(root, d);
  });
})();
`;

/** Records workspace: table picker, presets, search, sortable columns and paging. Rows open in the record form. */
const WORKSPACE_JS = String.raw`
(function () {
  var NK = window.NK, el = NK.el;
  var root, tables = [], cur = null, busy = false;

  function load(params) {
    if (busy) return;
    busy = true;
    var args = {
      table: params.table, preset: params.preset, query: params.query || '', search: params.search || '',
      order: params.order || '', offset: params.offset || 0, limit: params.limit || 25,
    };
    var note = root.querySelector('.ws-status');
    if (note) note.textContent = 'Loading...';
    NK.callTool('app_query_records', args)
      .then(function (d) { busy = false; render(d); })
      .catch(function (err) { busy = false; if (note) { note.textContent = ''; note.appendChild(el('span', { className: 'err', text: err.message })); } });
  }

  function params(over) {
    var p = { table: cur.table, preset: cur.preset, query: cur.query, search: cur.search, order: cur.order, offset: 0, limit: cur.limit };
    for (var k in over) p[k] = over[k];
    return p;
  }

  function tablePicker() {
    var sel = el('select', { 'aria-label': 'Table' });
    var known = false;
    tables.forEach(function (t) {
      if (t.name === cur.table) known = true;
      sel.appendChild(el('option', { value: t.name, selected: t.name === cur.table }, t.label));
    });
    if (!known) sel.appendChild(el('option', { value: cur.table, selected: true }, cur.table_label || cur.table));
    sel.appendChild(el('option', { value: '__other' }, 'Other table...'));
    sel.addEventListener('change', function () {
      if (sel.value === '__other') { sel.value = cur.table; otherTable(); return; }
      load({ table: sel.value, preset: '', offset: 0, limit: cur.limit });
    });
    return sel;
  }

  function otherTable() {
    var box = root.querySelector('.ws-other');
    if (!box) return;
    box.innerHTML = '';
    var input = el('input', { type: 'text', placeholder: 'Search tables by name or label' });
    var list = el('div', { className: 'ref-list ws-list' });
    var timer = null;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var term = input.value.trim();
      if (term.length < 2) { list.innerHTML = ''; return; }
      timer = setTimeout(function () {
        NK.callTool('app_list_tables', { term: term }).then(function (r) {
          list.innerHTML = '';
          (r.tables || []).forEach(function (t) {
            list.appendChild(el('div', { onclick: function () { box.innerHTML = ''; load({ table: t.name, preset: '', offset: 0, limit: cur.limit }); } },
              t.label + ' (' + t.name + ')'));
          });
          if (!(r.tables || []).length) list.appendChild(el('div', { className: 'muted', text: 'No tables found.' }));
        }).catch(function (err) { list.innerHTML = ''; list.appendChild(el('div', { className: 'err', text: err.message })); });
      }, 300);
    });
    box.appendChild(el('div', { className: 'ref' }, input, list));
    input.focus();
  }

  function openRow(row) {
    root.innerHTML = '';
    root.appendChild(el('p', { className: 'muted', text: 'Opening record...' }));
    NK.callTool('open_record_form', { table: cur.table, sys_id: row.sys_id })
      .then(function (d) {
        if (!d || d.error) throw new Error((d && d.error) || 'Could not load this record.');
        NK.renderRecord(root, d, { onBack: function () { render(cur); load(params({ offset: cur.offset })); } });
      })
      .catch(function (err) { render(cur); var s = root.querySelector('.ws-status'); if (s) s.appendChild(el('span', { className: 'err', text: err.message })); });
  }

  function render(d) {
    cur = d;
    root.innerHTML = '';
    root.appendChild(el('h1', { text: (d.table_label || d.table) + ' records' }));
    var search = el('input', { type: 'text', placeholder: d.is_task ? 'Search number or description' : 'Search', value: d.search || '' });
    search.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); load(params({ search: search.value })); } });
    root.appendChild(el('div', { className: 'row ws-bar' }, tablePicker(), search,
      el('button', { type: 'button', onclick: function () { load(params({ search: search.value })); } }, 'Search'),
      el('button', { type: 'button', onclick: function () { load(params({ offset: d.offset })); } }, 'Refresh')));
    root.appendChild(el('div', { className: 'ws-other' }));
    var chips = el('div', { className: 'ws-presets' });
    (d.presets || []).forEach(function (p) {
      chips.appendChild(el('button', { type: 'button', className: p.id === d.preset ? 'primary' : '', 'aria-pressed': p.id === d.preset ? 'true' : 'false',
        onclick: function () { load(params({ preset: p.id })); } }, p.label));
    });
    root.appendChild(chips);
    if (d.query) root.appendChild(el('p', { className: 'sub', text: 'Filter: ' + d.query }));
    var rows = d.rows || [];
    if (!rows.length) {
      root.appendChild(el('div', { className: 'banner', text: 'No records match this filter.' }));
    } else {
      var head = el('tr');
      (d.columns || []).forEach(function (c) {
        var sorted = d.order === c.name ? ' (asc)' : d.order === '-' + c.name ? ' (desc)' : '';
        head.appendChild(el('th', { scope: 'col' }, el('button', { type: 'button', className: 'linkish', title: 'Sort by ' + c.label,
          onclick: function () { load(params({ order: d.order === c.name ? '-' + c.name : c.name })); } }, c.label + sorted)));
      });
      var body = el('tbody');
      rows.forEach(function (r) {
        var tr = el('tr', { tabindex: '0', title: 'Open this record' });
        (d.columns || []).forEach(function (c) { tr.appendChild(el('td', { text: (r.cells && r.cells[c.name]) || '' })); });
        tr.addEventListener('click', function () { openRow(r); });
        tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') openRow(r); });
        body.appendChild(tr);
      });
      root.appendChild(el('div', { className: 'ws-scroll' }, el('table', { className: 'ws-table' }, el('thead', null, head), body)));
    }
    var from = rows.length ? d.offset + 1 : 0, to = d.offset + rows.length;
    var pager = el('div', { className: 'actions' },
      el('button', { type: 'button', disabled: d.offset <= 0, onclick: function () { load(params({ offset: Math.max(0, d.offset - d.limit) })); } }, 'Previous'),
      el('button', { type: 'button', disabled: !d.more, onclick: function () { load(params({ offset: d.offset + d.limit })); } }, 'Next'),
      el('span', { className: 'muted', text: rows.length ? 'Rows ' + from + ' to ' + to + (d.more ? ', more available' : '') : '' }),
      d.list_url ? el('button', { type: 'button', onclick: function () { NK.openLink(d.list_url); } }, 'Open list in ServiceNow') : null);
    root.appendChild(pager);
    root.appendChild(el('div', { className: 'ws-status muted' }));
    // Keep where the user is (table, filter, page) with the host as soon as it changes: some hosts
    // (Antigravity) send no teardown before closing a view, so there is no later moment to save it.
    NK.saveViewState({ table: d.table, preset: d.preset, query: d.query || '', search: d.search || '', order: d.order || '', offset: d.offset || 0 });
  }

  NK.start('NowAIKit workspace', function (d) {
    root = document.getElementById('app');
    if (!d || d.error) return NK.fail((d && d.error) || 'Could not load the workspace.');
    tables = d.tables || [];
    render(d);
    // Opened by hand from the host (called with {}): return to the list the user last had open.
    var saved = NK.viewState;
    var manual = !NK.toolInput || !Object.keys(NK.toolInput).length;
    if (manual && saved && saved.table && (saved.table !== d.table || saved.preset !== d.preset || saved.search || saved.offset)) {
      load({ table: saved.table, preset: saved.preset, query: saved.query, search: saved.search, order: saved.order, offset: saved.offset, limit: d.limit });
    }
  });
})();
`;

const APPROVALS_JS = String.raw`
(function () {
  var NK = window.NK, el = NK.el;
  NK.start('NowAIKit approvals', function (d) {
    var root = document.getElementById('app');
    if (!d || d.error) return NK.fail((d && d.error) || 'Could not load approvals.');
    root.innerHTML = '';
    var items = d.approvals || [];
    root.appendChild(el('h1', { text: 'Waiting for your approval' }));
    root.appendChild(el('p', { className: 'sub', text: items.length ? items.length + ' pending' + (d.more ? ' (showing the first ' + items.length + ')' : '') : 'Nothing is waiting for you.' }));
    var decided = [];
    items.forEach(function (a) {
      var comment = el('input', { type: 'text', placeholder: 'Comment (required to reject)' });
      var status = el('div');
      var approve = el('button', { type: 'button', className: 'primary' }, 'Approve');
      var reject = el('button', { type: 'button', className: 'danger' }, 'Reject');
      var card = el('div', { className: 'card' },
        el('h2', { text: (a.number ? a.number + ': ' : '') + (a.short_description || a.document || 'Approval') }),
        el('div', { className: 'meta', text: [a.type, a.requested_by ? 'requested by ' + a.requested_by : '', a.requested_for && a.requested_for !== a.requested_by ? 'for ' + a.requested_for : '', a.created ? 'since ' + a.created : '', a.price ? a.price : ''].filter(Boolean).join('  ·  ') }),
        el('div', { className: 'row' }, comment, approve, reject,
          a.url ? el('button', { type: 'button', onclick: function () { NK.openLink(a.url); } }, 'Open') : null),
        status);
      function decide(decision) {
        status.innerHTML = '';
        if (decision === 'rejected' && !comment.value.trim()) { status.appendChild(el('div', { className: 'err', text: 'Add a comment to reject.' })); comment.focus(); return; }
        approve.disabled = reject.disabled = true;
        NK.callTool('app_decide_approval', { sys_id: a.sys_id, decision: decision, comments: comment.value.trim() })
          .then(function () {
            card.querySelector('.row').remove();
            status.appendChild(el('div', { className: 'banner ok', text: decision === 'approved' ? 'Approved.' : 'Rejected.' }));
            decided.push((decision === 'approved' ? 'approved ' : 'rejected ') + (a.number || a.sys_id));
            if (decided.length === items.length) NK.sendMessage('I went through my approvals in the form: ' + decided.join(', ') + '.');
          })
          .catch(function (err) { approve.disabled = reject.disabled = false; status.appendChild(el('div', { className: 'err', text: err.message })); });
      }
      approve.addEventListener('click', function () { decide('approved'); });
      reject.addEventListener('click', function () { decide('rejected'); });
      root.appendChild(card);
    });
  });
})();
`;

function page(title: string, viewJs: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${BASE_CSS}</style>
</head>
<body>
<div id="app"><p class="muted">Loading...</p></div>
<script>${BRIDGE_JS}</script>
<script>${FIELDS_JS}</script>
<script>${viewJs}</script>
</body>
</html>`;
}

export const CATALOG_FORM_HTML = page('Catalog request', CATALOG_JS);
export const RECORD_FORM_HTML = page('Record form', RECORD_RENDER_JS + RECORD_JS);
export const APPROVALS_HTML = page('Approvals', APPROVALS_JS);
export const WORKSPACE_HTML = page('Records workspace', RECORD_RENDER_JS + WORKSPACE_JS);
