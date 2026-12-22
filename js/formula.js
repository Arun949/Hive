// Small, safe formula language for database properties (no eval).
// Syntax: prop("Name"), numbers, "text", true/false, + - * / %, == != < > <= >=, and/or/not (also && || !),
// cond ? a : b, and functions: if, concat, length, round, floor, ceil, abs, min, max, sum, now, today,
// dateBetween, dateAdd, formatDate, contains, lower, upper, empty, toNumber, join, format.

const FUNCS = {
  if: (c, a, b) => (truthy(c) ? a : b),
  concat: (...a) => a.map(str).join(''),
  join: (list, sep = ', ') => (Array.isArray(list) ? list.map(str).join(str(sep)) : str(list)),
  length: (x) => (Array.isArray(x) ? x.length : str(x).length),
  round: (x, d = 0) => { const m = 10 ** num(d); return Math.round(num(x) * m) / m; },
  floor: (x) => Math.floor(num(x)),
  ceil: (x) => Math.ceil(num(x)),
  abs: (x) => Math.abs(num(x)),
  min: (...a) => Math.min(...a.flat().map(num)),
  max: (...a) => Math.max(...a.flat().map(num)),
  sum: (...a) => a.flat().reduce((s, x) => s + num(x), 0),
  now: () => new Date(),
  today: () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; },
  dateBetween: (a, b, unit = 'days') => { const ms = date(a) - date(b); return Math.trunc(ms / UNITS[unitOf(unit)]); },
  dateAdd: (d, n, unit = 'days') => { const x = new Date(date(d)); const u = unitOf(unit);
    if (u === 'months') x.setMonth(x.getMonth() + num(n)); else if (u === 'years') x.setFullYear(x.getFullYear() + num(n)); else x.setTime(x.getTime() + num(n) * UNITS[u]); return x; },
  formatDate: (d) => (isNaN(date(d)) ? '' : date(d).toLocaleDateString()),
  contains: (a, b) => (Array.isArray(a) ? a.map(str).includes(str(b)) : str(a).toLowerCase().includes(str(b).toLowerCase())),
  lower: (s) => str(s).toLowerCase(),
  upper: (s) => str(s).toUpperCase(),
  empty: (x) => x == null || x === '' || (Array.isArray(x) && !x.length),
  not: (x) => !truthy(x),
  and: (...a) => a.every(truthy),
  or: (...a) => a.some(truthy),
  toNumber: (x) => num(x),
  format: (x) => str(x),
};
const UNITS = { minutes: 6e4, hours: 36e5, days: 864e5, weeks: 6048e5, months: 2629746e3, years: 31556952e3 };
const unitOf = (u) => { u = str(u).toLowerCase(); return Object.keys(UNITS).find((k) => k.startsWith(u.replace(/s$/, ''))) || 'days'; };

export const truthy = (x) => (Array.isArray(x) ? x.length > 0 : !!x);
const num = (x) => (x instanceof Date ? x.getTime() : typeof x === 'boolean' ? +x : x === '' || x == null ? 0 : +x || 0);
const str = (x) => (x == null ? '' : x instanceof Date ? x.toLocaleDateString() : Array.isArray(x) ? x.map(str).join(', ') : typeof x === 'number' ? fmtNum(x) : String(x));
const date = (x) => (x instanceof Date ? x : new Date(x));
export const fmtNum = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

function tokenize(src) {
  const out = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) { const m = src.slice(i).match(/^\d*\.?\d+(e[+-]?\d+)?/i); if (!m) throw new Error('bad number'); out.push({ t: 'num', v: +m[0] }); i += m[0].length; continue; }
    if (c === '"' || c === "'") { let j = i + 1, s = ''; while (j < src.length && src[j] !== c) { if (src[j] === '\\') j++; s += src[j++]; } if (j >= src.length) throw new Error('missing closing quote'); out.push({ t: 'str', v: s }); i = j + 1; continue; }
    if (/[A-Za-z_]/.test(c)) { const m = src.slice(i).match(/^[A-Za-z_]\w*/)[0]; out.push({ t: 'id', v: m }); i += m.length; continue; }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/%<>!(),?:'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    throw new Error(`unexpected "${c}"`);
  }
  return out;
}

// Pratt parser producing a tiny AST
export function parse(src) {
  const toks = tokenize(src); let p = 0;
  const peek = () => toks[p]; const next = () => toks[p++];
  const isOp = (v) => peek()?.t === 'op' && peek().v === v;
  const expect = (v) => { if (!isOp(v)) throw new Error(`expected "${v}"`); p++; };
  const BP = { '?': 1, '||': 2, or: 2, '&&': 3, and: 3, '==': 4, '!=': 4, '<': 5, '>': 5, '<=': 5, '>=': 5, '+': 6, '-': 6, '*': 7, '/': 7, '%': 7 };
  const binOp = () => { const t = peek(); if (!t) return null; if (t.t === 'op' && t.v in BP) return t.v; if (t.t === 'id' && (t.v === 'and' || t.v === 'or')) return t.v; return null; };
  function prefix() {
    const t = next(); if (!t) throw new Error('formula ends too early');
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = expr(0); expect(')'); return e; }
    if (t.t === 'op' && (t.v === '-' || t.v === '!')) return { k: 'un', op: t.v, a: expr(8) };
    if (t.t === 'id') {
      if (t.v === 'true' || t.v === 'false') return { k: 'lit', v: t.v === 'true' };
      if (t.v === 'not' && !isOp('(')) return { k: 'un', op: '!', a: expr(8) };
      if (isOp('(')) {
        p++; const args = [];
        if (!isOp(')')) { do { args.push(expr(0)); } while (isOp(',') && ++p); }
        expect(')');
        if (t.v === 'prop') { if (args[0]?.k !== 'lit') throw new Error('prop() needs a name in quotes'); return { k: 'prop', name: args[0].v }; }
        if (!(t.v in FUNCS)) throw new Error(`unknown function ${t.v}()`);
        return { k: 'call', f: t.v, args };
      }
      throw new Error(`unknown name "${t.v}" (use prop("${t.v}") for a property)`);
    }
    throw new Error(`unexpected "${t.v}"`);
  }
  function expr(min) {
    let left = prefix();
    for (;;) {
      const op = binOp(); if (!op || BP[op] <= min) break;
      p++;
      if (op === '?') { const a = expr(0); expect(':'); const b = expr(0); left = { k: 'if', c: left, a, b }; continue; }
      left = { k: 'bin', op, a: left, b: expr(BP[op]) };
    }
    return left;
  }
  const ast = expr(0);
  if (p < toks.length) throw new Error(`unexpected "${toks[p].v}"`);
  return ast;
}

export function evaluate(ast, getProp) {
  const ev = (n) => {
    switch (n.k) {
      case 'lit': return n.v;
      case 'prop': return getProp(n.name);
      case 'un': { const a = ev(n.a); return n.op === '-' ? -num(a) : !truthy(a); }
      case 'if': return truthy(ev(n.c)) ? ev(n.a) : ev(n.b);
      case 'call': {
        if (n.f === 'if') return truthy(ev(n.args[0])) ? ev(n.args[1]) : ev(n.args[2]);
        return FUNCS[n.f](...n.args.map(ev));
      }
      case 'bin': {
        if (n.op === '&&' || n.op === 'and') return truthy(ev(n.a)) && truthy(ev(n.b));
        if (n.op === '||' || n.op === 'or') return truthy(ev(n.a)) || truthy(ev(n.b));
        const a = ev(n.a), b = ev(n.b);
        const cmp = (x, y) => (x instanceof Date || y instanceof Date ? [num(date(x)), num(date(y))] : typeof x === 'number' || typeof y === 'number' ? [num(x), num(y)] : [str(x), str(y)]);
        switch (n.op) {
          case '+': return typeof a === 'string' || typeof b === 'string' || Array.isArray(a) ? str(a) + str(b) : num(a) + num(b);
          case '-': return num(a) - num(b);
          case '*': return num(a) * num(b);
          case '/': return num(b) === 0 ? NaN : num(a) / num(b);
          case '%': return num(a) % num(b);
          case '==': { const [x, y] = cmp(a, b); return x === y; }
          case '!=': { const [x, y] = cmp(a, b); return x !== y; }
          case '<': { const [x, y] = cmp(a, b); return x < y; }
          case '>': { const [x, y] = cmp(a, b); return x > y; }
          case '<=': { const [x, y] = cmp(a, b); return x <= y; }
          case '>=': { const [x, y] = cmp(a, b); return x >= y; }
        }
      }
    }
    throw new Error('bad formula');
  };
  return ev(ast);
}

const cache = new Map();
export function compile(src) {
  if (!cache.has(src)) { try { cache.set(src, { ast: parse(src) }); } catch (e) { cache.set(src, { error: e.message }); } }
  return cache.get(src);
}

export function formatResult(v) {
  if (v == null) return '';
  if (v instanceof Date) return isNaN(v) ? '' : v.toLocaleDateString();
  if (typeof v === 'boolean') return v ? '✓' : '✗';
  if (typeof v === 'number') return isNaN(v) ? '' : fmtNum(v);
  return str(v);
}
export const FORMULA_HELP = 'Examples: prop("Price") * prop("Qty") · if(prop("Done"), "✅", "⏳") · dateBetween(prop("Due"), today(), "days") · concat(prop("Name"), " – ", prop("Company")) · length(prop("Interviews"))';
