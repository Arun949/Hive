import { h, esc, EMOJIS } from './util.js';

/* ---------- Popup menu with keyboard navigation and optional filtering ---------- */
class Menu {
  el = document.getElementById('menu');
  items = [];
  shown = [];
  idx = 0;
  onClose = null;
  get isOpen() { return !this.el.classList.contains('hidden'); }

  // items: [{label, icon, sub, keywords, action, danger, sep, heading}]
  open(items, anchor, { filter = '', input = false, onClose = null, width } = {}) {
    this.items = items;
    this.onClose = onClose;
    this.input = input;
    this.el.style.width = width ? width + 'px' : '';
    this.el.classList.remove('hidden');
    this.render(filter);
    this.position(anchor);
    if (input) setTimeout(() => this.el.querySelector('input.minput')?.focus(), 0);
  }
  position(anchor) {
    const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
    const mh = this.el.offsetHeight, mw = this.el.offsetWidth;
    let top = r.bottom + 4, left = r.left;
    if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 4);
    if (left + mw > innerWidth - 8) left = innerWidth - mw - 8;
    this.el.style.top = top + 'px';
    this.el.style.left = Math.max(8, left) + 'px';
  }
  render(filter = '') {
    this.filter = filter;
    const q = filter.toLowerCase().trim();
    const match = (it) => !q || (it.label + ' ' + (it.keywords || '')).toLowerCase().includes(q);
    this.shown = this.items.filter((it) => !it.sep && !it.heading && match(it));
    this.el.innerHTML = '';
    if (this.input) {
      const inp = h('input', { class: 'minput', placeholder: typeof this.input === 'string' ? this.input : 'Filter…', value: filter });
      inp.addEventListener('input', () => { this.render(inp.value); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); });
      inp.addEventListener('keydown', (e) => this.key(e));
      this.el.append(inp);
    }
    if (!this.shown.length) { this.el.append(h('div', { class: 'mlabel' }, 'No results')); this.idx = 0; return; }
    this.idx = Math.min(this.idx, this.shown.length - 1);
    this.items.forEach((it) => {
      if (q && (it.sep || it.heading)) return;
      if (it.sep) return this.el.append(h('div', { class: 'msep' }));
      if (it.heading) return this.el.append(h('div', { class: 'mlabel' }, it.heading));
      if (!match(it)) return;
      const i = this.shown.indexOf(it);
      const row = h('button', { class: 'mi' + (i === this.idx ? ' active' : '') + (it.danger ? ' danger' : '') },
        it.icon != null ? h('span', { class: 'mi-ic' }, it.icon) : null,
        h('span', {}, h('div', {}, it.label), it.sub ? h('div', { class: 'mi-sub' }, it.sub) : null));
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => { this.idx = i; this.pick(); });
      row.addEventListener('mousemove', () => { if (this.idx !== i) { this.idx = i; this.highlight(); } });
      this.el.append(row);
    });
  }
  highlight() {
    const rows = this.el.querySelectorAll('.mi');
    rows.forEach((r, i) => r.classList.toggle('active', i === this.idx));
    rows[this.idx]?.scrollIntoView({ block: 'nearest' });
  }
  move(d) { if (!this.shown.length) return; this.idx = (this.idx + d + this.shown.length) % this.shown.length; this.highlight(); }
  pick() {
    const it = this.shown[this.idx];
    if (!it) return;
    this.close(true);
    it.action?.();
  }
  key(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); this.move(1); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); this.move(-1); return true; }
    if (e.key === 'Enter') { e.preventDefault(); this.pick(); return true; }
    if (e.key === 'Escape') { e.preventDefault(); this.close(); return true; }
    return false;
  }
  close(picked = false) {
    if (!this.isOpen) return;
    this.el.classList.add('hidden');
    this.idx = 0;
    const cb = this.onClose; this.onClose = null;
    cb?.(picked);
  }
  // custom content (emoji picker, inputs)
  custom(node, anchor, { onClose } = {}) {
    this.items = []; this.shown = []; this.input = false; this.onClose = onClose;
    this.el.style.width = '';
    this.el.innerHTML = '';
    this.el.append(node);
    this.el.classList.remove('hidden');
    this.position(anchor);
  }
}
export const menu = new Menu();

document.addEventListener('mousedown', (e) => {
  if (menu.isOpen && !menu.el.contains(e.target)) menu.close();
});

/* ---------- Modal ---------- */
const overlay = document.getElementById('overlay');
let modalClose = null;
export function modal(title, body, { onClose, bare = false } = {}) {
  overlay.innerHTML = '';
  const box = h('div', { class: 'modal' });
  if (!bare) box.append(h('div', { class: 'modal-head' }, title, h('button', { class: 'icon-btn', onclick: closeModal }, '✕')));
  const b = bare ? body : h('div', { class: 'modal-body' }, body);
  box.append(b);
  overlay.append(box);
  overlay.classList.remove('hidden');
  modalClose = onClose;
  return box;
}
export function closeModal() {
  overlay.classList.add('hidden');
  overlay.innerHTML = '';
  const cb = modalClose; modalClose = null; cb?.();
}
overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.classList.contains('hidden') && !menu.isOpen) closeModal(); });
export const modalOpen = () => !overlay.classList.contains('hidden');

/* ---------- Toast ---------- */
let toastT;
export function toast(msg, ms = 2600) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.add('hidden'), ms);
}

/* ---------- Pickers ---------- */
export function emojiPicker(anchor, onPick, { allowRemove = true } = {}) {
  const grid = h('div', { class: 'emoji-grid' });
  EMOJIS.forEach((em) => grid.append(h('button', { onclick: () => { menu.close(); onPick(em); } }, em)));
  const custom = h('input', { class: 'minput', placeholder: 'Or type/paste any emoji and press Enter' });
  custom.addEventListener('keydown', (e) => { if (e.key === 'Enter' && custom.value.trim()) { menu.close(); onPick(custom.value.trim().slice(0, 4)); } });
  const wrap = h('div', {}, custom, grid,
    allowRemove ? h('button', { class: 'mi', onclick: () => { menu.close(); onPick(''); } }, 'Remove icon') : null);
  menu.custom(wrap, anchor);
  custom.focus();
}

export function textPrompt(anchor, { placeholder = '', value = '', onSubmit }) {
  const inp = h('input', { class: 'minput', placeholder, value });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); menu.close(); onSubmit(inp.value.trim()); }
    if (e.key === 'Escape') menu.close();
  });
  menu.custom(h('div', { style: 'width:300px' }, inp), anchor);
  setTimeout(() => { inp.focus(); inp.select(); }, 0);
}

export function confirmBox(title, text, okLabel, onOk) {
  const body = h('div', {},
    h('p', {}, text),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn danger', onclick: () => { closeModal(); onOk(); } }, okLabel),
      h('button', { class: 'btn', onclick: closeModal }, 'Cancel')));
  modal(title, body);
}

export { esc };
