// Building blocks for the "app" screens (CRM, Stats, Meetings): header, KPI tiles, panels, pills, avatars.
import { h } from './util.js';

export function appHead(title, sub, actions = [], extra = null) {
  return h('div', { class: 'app-head' },
    h('div', { class: 'app-head-t' }, h('h1', {}, title), sub ? h('div', { class: 'app-sub' }, ...[].concat(sub)) : null),
    extra,
    h('div', { class: 'app-actions' }, ...actions.filter(Boolean)));
}
export const btn = (label, onclick, kind = '') => h('button', { class: 'abtn' + (kind ? ' ' + kind : ''), onclick }, label);

// value tile; tone = neutral | blue | amber | red | green | violet
export function kpi(label, value, tone = 'neutral', hint = '', onclick = null) {
  return h(onclick ? 'button' : 'div', { class: 'kpi t-' + tone + (onclick ? ' click' : ''), onclick },
    h('div', { class: 'kpi-l' }, h('i', { class: 'kpi-dot' }), label),
    h('div', { class: 'kpi-v' }, String(value)),
    hint ? h('div', { class: 'kpi-h' }, hint) : null);
}
export function panel(title, body, { actions = [], empty = null, cls = '' } = {}) {
  const items = Array.isArray(body) ? body.filter(Boolean) : [body].filter(Boolean);
  return h('section', { class: 'apanel ' + cls },
    title ? h('div', { class: 'apanel-h' }, h('h2', {}, title), h('div', { class: 'apanel-a' }, ...actions.filter(Boolean))) : null,
    h('div', { class: 'apanel-b' }, ...(items.length ? items : [h('div', { class: 'aempty' }, empty || 'Nothing here yet')])));
}
const STATUS_TONE = { todo: 'neutral', progress: 'blue', waiting: 'amber', blocked: 'red', cancelled: 'slate', done: 'green', planning: 'violet', active: 'blue', hold: 'amber', lead: 'violet', past: 'slate' };
export const pill = (label, key) => label ? h('span', { class: 'pill t-' + (STATUS_TONE[key] || 'neutral') }, h('i'), label) : null;
const PRIO = { low: ['Low', 'slate'], medium: ['Medium', 'blue'], high: ['High', 'amber'], urgent: ['Urgent', 'red'] };
export const prio = (key) => PRIO[key] ? h('span', { class: 'prio t-' + PRIO[key][1], title: PRIO[key][0] + ' priority' }, '●', ' ' + PRIO[key][0]) : null;

const COLORS = ['#ef4444', '#f59e0b', '#10b981', '#0ea5e9', '#8b5cf6', '#ec4899', '#14b8a6'];
export const initials = (n) => String(n || '?').split(/[\s._@-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
export function avatar(name, size = 22) {
  let x = 0; for (const ch of String(name || '')) x = (x + ch.charCodeAt(0)) % COLORS.length;
  return h('span', { class: 'av', title: name || '', style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px;background:${COLORS[x]}` }, initials(name));
}
export const segmented = (opts, cur, onPick) => h('div', { class: 'seg' }, ...opts.map(([k, l]) => h('button', { class: k === cur ? 'on' : '', onclick: () => onPick(k) }, l)));

// a labelled form field
export const field = (label, el, hint = '') => h('label', { class: 'ffield' }, h('span', { class: 'ff-l' }, label), el, hint ? h('span', { class: 'ff-h' }, hint) : null);
export function select(options, value) {
  const s = h('select', { class: 'finput' }, ...options.map(([v, l]) => h('option', { value: v }, l)));
  s.value = value ?? '';
  return s;
}
// pick one of a few values as buttons (e.g. priority)
export function chooser(options, value) {
  const wrap = h('div', { class: 'chooser' });
  wrap.value = value;
  const draw = () => { wrap.innerHTML = ''; options.forEach(([v, l, tone]) => wrap.append(h('button', { type: 'button', class: 'ch t-' + (tone || 'neutral') + (wrap.value === v ? ' on' : ''), onclick: () => { wrap.value = v; draw(); } }, h('i'), l))); };
  draw();
  return wrap;
}
export const relDay = (d) => {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const diff = Math.round((x - t) / 864e5);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return x.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' });
};
export const greeting = () => { const hr = new Date().getHours(); return hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'; };
