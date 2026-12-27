/* THE PACKAGED SHEET'S TICK COLUMN - the sidecar that ships beside Build_sheet.html in a build package.
 *
 * It is a SIDECAR and not part of the page on purpose. The sheet is a clone of the Builder's Download
 * surface, and that surface has no tick boxes; putting them in the markup would make the sheet a
 * different page from the one it copies. So the boxes are added here, at read time, by a file that can
 * be deleted without changing what the sheet says.
 *
 * Saving and loading are the same act: a tick writes immediately, opening the page reads back. No
 * buttons, no export step, nothing to remember to press.
 *
 * WHERE IT KEEPS THEM, and the honest limits of that. localStorage, keyed by the build code the packager
 * stamped on <body>, so two packages cut from different configurations never share ticks. Verified to
 * work and survive a reload on a file:// page in Chromium. It is per-browser and per-device: ticking at
 * the laptop does not show on the phone, and clearing site data clears the ticks. Safari refuses storage
 * to file:// pages outright - there the boxes still tick, they just do not come back. Every access is
 * wrapped, so a refusal costs the ticking, never the page.
 */
(function () {
  'use strict';

  var PREFIX = 'monolith.package.checks.';
  var build = (document.body && document.body.getAttribute('data-package-build')) || 'build';
  var key = PREFIX + build;

  function load() {
    try {
      var raw = window.localStorage.getItem(key);
      var former = (document.body.getAttribute('data-former-builds') || '').split(' ');
      for (var i = 0; raw === null && i < former.length; i++) {
        if (former[i]) raw = window.localStorage.getItem(PREFIX + former[i]);
      }
      var parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function save(state) {
    try {
      window.localStorage.setItem(key, JSON.stringify(state));
    } catch (e) {
      /* no storage on this page - the boxes still tick, they just do not come back */
    }
  }

  var state = load();

  // NO LOOK OF ITS OWN. The box is the Builder's chrome mark (core/chrome.css .chrome-tick) and the column is
  // the BOM row's own (core/studio.css THE TICK COLUMN), both in the stylesheets the sheet already inlines, so a
  // tick is drawn by the same tokens as everything around it. This file only adds the cells and keeps them.

  // Only the bill of materials. The Files card is the same table class, and a file is not a part you
  // pick off a shelf.
  var rows = document.querySelectorAll('#bomSec table.bom tbody tr');

  // Each row's identity: category, part and quantity together, so a BOM that changes never hands an old tick to a new line.
  function rowIdentity(row) {
    var group = row.closest ? row.closest('.bomcat') : null;
    var label = group && group.querySelector('.bcname');
    var name = row.querySelector('td:not(.qty):not(.filescell)');
    var qty = row.querySelector('td.qty');
    var category = (label && label.textContent || '').trim();
    var tick = name && name.getAttribute('data-tick');
    var item = (name && (tick || name.textContent) || '').trim(), count = (qty && qty.textContent || '').trim();
    var kit = /(^|\s)bomkit(\s|$)/.test(row.className || '');
    var words = name && !kit ? Array.prototype.map.call(name.childNodes, function (node) { return node.textContent.trim(); }).filter(Boolean).join(' ') : item;
    return {
      id: [category, item, count].join(' | '),
      label: [category, words || item, count].join(' | '),
      kit: kit && tick ? { head: category + ' | ' + item, tail: ' | ' + count } : null
    };
  }
  // A shop heading (tr.bomshop) groups the lines under it and is not a part, so it gets no box.
  var rowList = Array.prototype.filter.call(rows, function (row) { return !row.querySelector('td.bomtick') && !/(^|\s)bomshop(\s|$)/.test(row.className || ''); });
  var identities = rowList.map(rowIdentity);
  var current = Object.create(null);
  identities.forEach(function (identity, index) {
    var shared = rowList[index].getAttribute('data-shared-tick') === 'true';
    current[identity.id] = shared || current[identity.id] ? 'shared' : 'unique';
  });

  // A KIT'S OWN TICK. An earlier sheet saved a kit under its whole cell: the kit's name, then at once its count of
  // distinct items, then every part listed inside it. That text changes with any wording inside the kit, so a kit row
  // is now saved under its name alone. Once, before any box is drawn, every saved key that is recognisably the earlier
  // identity of a kit on this sheet (its category, its name followed directly by its item count, its quantity) and
  // that no row of this sheet owns is folded into the kit's own key and removed, so an untick stays an untick.
  var migrated = false;
  identities.forEach(function (identity) {
    if (!identity.kit) return;
    var head = identity.kit.head, tail = identity.kit.tail;
    Object.keys(state).forEach(function (saved) {
      if (saved === identity.id || current[saved]) return;
      if (saved.indexOf(head) !== 0 || saved.length < head.length + tail.length || saved.slice(-tail.length) !== tail) return;
      if (!/^\d+ distinct item/.test(saved.slice(head.length))) return;   // a longer kit or row name is not this kit
      if (current[identity.id] === 'unique' && state[saved] === 1) state[identity.id] = 1;
      delete state[saved];
      migrated = true;
    });
  });

  rowList.forEach(function (row, index) {
    // Keep each line tied to its own project and part, even if a different line stops matching it.
    // Carry a former check over only if it can belong to exactly one line. Retire the old key either
    // way so it cannot check a different line when the builder changes which parts to reuse.
    var id = identities[index].id, source = row.getAttribute('data-bom-key');
    var saved = source ? JSON.stringify([id, source]) : id;
    if (source && state[id] === 1) {
      if (current[id] === 'unique') state[saved] = 1;
      delete state[id];
      migrated = true;
    }

    // A native checkbox, hidden the way a choice row hides its radio, inside the label that is its target, and
    // the mark that draws it. The keyboard, a screen reader and a click on the label all reach the real box.
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'chrome-choice-native';
    box.checked = state[saved] === 1;
    box.setAttribute('aria-label', 'Picked: ' + identities[index].label);
    box.addEventListener('change', function () {
      if (box.checked) state[saved] = 1;
      else delete state[saved];
      save(state);
    });
    var mark = document.createElement('span');
    mark.className = 'chrome-choice-mark';
    mark.setAttribute('aria-hidden', 'true');
    var target = document.createElement('label');
    target.className = 'chrome-tick';
    target.appendChild(box);
    target.appendChild(mark);

    var cell = document.createElement('td');
    cell.className = 'bomtick';
    cell.appendChild(target);
    row.insertBefore(cell, row.firstChild);
  });

  if (migrated) save(state);

  // ON PAPER EVERY GROUP IS OPEN. The sheet opens with its groups shut, as Download does, and a shut group
  // prints as its head alone, so a printed list would lose the parts inside it. Each group the reader left
  // shut is opened for the print and shut again after it.
  var opened = [];
  window.addEventListener('beforeprint', function () {
    Array.prototype.forEach.call(document.querySelectorAll('#bomSec details:not([open])'), function (group) {
      group.open = true;
      opened.push(group);
    });
  });
  window.addEventListener('afterprint', function () {
    opened.forEach(function (group) { group.open = false; });
    opened = [];
  });
})();
