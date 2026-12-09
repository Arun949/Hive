// Page templates: built-in ones for a young startup team, plus any page saved as a template
// (saved templates are pages with template: true, hidden from the page tree).
import { uid } from './store.js';
import { h, esc } from './util.js';

const B = (type, html = '', extra = {}) => ({ id: uid(), type, html, ...extra });
const today = () => new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export const BUILT_IN = [
  { key: 'meeting', icon: '📝', name: 'Meeting notes', cover: 'aurora', blocks: () => [
    B('callout', `<b>Date:</b> ${today()} · <b>Attendees:</b> `), B('h2', 'Agenda'), B('bullet'), B('h2', 'Notes'), B('p'),
    B('h2', 'Decisions'), B('bullet'), B('h2', 'Action items'), B('todo', '@owner: what, by when')] },
  { key: 'interview', icon: '🎤', name: 'Customer interview', cover: 'sunrise', blocks: () => [
    B('callout', '<b>Mom Test reminder:</b> ask about their life and past behaviour, not your idea. No pitching, no "would you…".'),
    B('h2', 'Who'), B('bullet', '<b>Name / company:</b> '), B('bullet', '<b>Role, size, sector:</b> '), B('bullet', '<b>Date and how we met:</b> '),
    B('h2', 'Their world today'), B('toggle', 'Walk me through the last time this came up', { body: '' }), B('toggle', 'What did it cost you (time, money, stress)?', { body: '' }),
    B('toggle', 'What have you tried already? Why did it not work?', { body: '' }), B('toggle', 'Who else is involved in the decision?', { body: '' }),
    B('h2', 'Key quotes'), B('quote'), B('h2', 'What we learned'), B('bullet'),
    B('h2', 'Signal'), B('todo', 'They offered time, data, money or an intro (real commitment)'), B('h2', 'Next step'), B('todo')] },
  { key: 'weekly', icon: '📅', name: 'Weekly review', cover: 'mountains', blocks: () => [
    B('callout', `Week of ${today()}`), B('h2', 'Wins'), B('bullet'), B('h2', 'Numbers'),
    B('table', '', { rows: [['Metric', 'Target', 'Actual'], ['Interviews done', '', ''], ['Pilots signed', '', ''], ['Hours on product', '', '']], header: true }),
    B('h2', 'What did not go well'), B('bullet'), B('h2', 'What I learned'), B('bullet'), B('h2', 'Top 3 for next week'), B('todo'), B('todo'), B('todo')] },
  { key: 'project', icon: '📋', name: 'Project plan', cover: 'blueprint', blocks: () => [
    B('h2', 'Goal'), B('p', 'One sentence: what does "done" look like?'), B('h2', 'Why now'), B('p'),
    B('h2', 'Scope'), B('bullet', '<b>In:</b> '), B('bullet', '<b>Out:</b> '), B('h2', 'Milestones'),
    B('table', '', { rows: [['Milestone', 'Owner', 'Due'], ['', '', ''], ['', '', '']], header: true }),
    B('h2', 'Risks'), B('bullet'), B('h2', 'Tasks'), B('todo')] },
  { key: 'decision', icon: '⚖️', name: 'Decision record', cover: 'paper', blocks: () => [
    B('callout', `<b>Status:</b> proposed · <b>Date:</b> ${today()} · <b>Decider:</b> `), B('h2', 'Context'), B('p'),
    B('h2', 'Options'), B('toggle', 'Option A', { body: 'Pros / cons' }), B('toggle', 'Option B', { body: 'Pros / cons' }),
    B('h2', 'Decision'), B('p'), B('h2', 'Consequences'), B('bullet'), B('h2', 'Review date'), B('p')] },
  { key: 'idea', icon: '💡', name: 'Idea brief', cover: 'dots', blocks: () => [
    B('h2', 'Problem'), B('p', 'Who has it, how often, how painful?'), B('h2', 'Idea'), B('p'), B('h2', 'Evidence so far'), B('bullet'),
    B('h2', 'Cheapest test'), B('p', 'What could we try this week to learn if it is real?'), B('h2', 'Success looks like'), B('p')] },
  { key: 'pilot', icon: '🔋', name: 'Pilot report', cover: 'waves', blocks: () => [
    B('callout', '<b>Customer:</b>  · <b>Site:</b>  · <b>Period:</b> '), B('h2', 'Setup'), B('bullet', 'Solar (kWp): '), B('bullet', 'Battery (kWh): '), B('bullet', 'Tariff: '),
    B('h2', 'Results'), B('table', '', { rows: [['', 'Before', 'With Hive plan'], ['Grid kWh', '', ''], ['Cost (€)', '', ''], ['Self-consumption', '', '']], header: true }),
    B('h2', 'Savings'), B('p'), B('h2', 'Customer feedback'), B('quote'), B('h2', 'Next steps'), B('todo')] },
  { key: 'todo', icon: '✅', name: 'To-do list', cover: 'forest', blocks: () => [B('h2', 'Today'), B('todo'), B('todo'), B('h2', 'This week'), B('todo'), B('h2', 'Later'), B('todo')] },
];

const copyBlocks = (blocks) => JSON.parse(JSON.stringify(blocks || [])).map((b) => ({ ...b, id: uid() }));

export function savedTemplates(store) { return store.live().filter((p) => p.template); }

export function applyTemplate(app, pageId, t) {
  const p = app.store.get(pageId); if (!p) return;
  const patch = t.builtin
    ? { blocks: t.blocks(), icon: p.icon || t.icon, cover: p.cover || `assets/covers/${t.cover}.svg`, title: p.title || '' }
    : { blocks: copyBlocks(t.page.blocks), icon: p.icon || t.page.icon || '', cover: p.cover || t.page.cover || '' };
  app.store.update(pageId, patch);
  app.renderPage();
}

// Row of template chips shown on an empty page.
export function templateChooser(app, page) {
  const all = [...BUILT_IN.map((t) => ({ ...t, builtin: true })), ...savedTemplates(app.store).map((p) => ({ page: p, icon: p.icon || '📄', name: p.title || 'Untitled template' }))];
  return h('div', { class: 'tpl-chooser' },
    h('div', { class: 'tpl-label' }, 'Start with a template'),
    h('div', { class: 'tpl-row' }, ...all.map((t) => h('button', { class: 'tpl-chip', onclick: () => applyTemplate(app, page.id, t) }, h('span', {}, t.icon), esc(t.name)))));
}

export const isBlank = (p) => !p.template && p.kind !== 'db' && (!p.blocks?.length || (p.blocks.length === 1 && p.blocks[0].type === 'p' && !p.blocks[0].html));
