// Tiny spreadsheet evaluator — implements make.fun's formula subset v1 (SPEC.md).
// One program: reads every /input/<id>/workbook.txt and writes /output/<id>/values.txt.
// Deterministic, stdlib-only, no network, no clock. Node 22, erasable TypeScript.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- values

type Value = number | string | boolean | null | { code: string };

const ERR = (code: string): Value => ({ code });
const isErr = (v: Value): v is { code: string } =>
  v !== null && typeof v === 'object' && typeof (v as { code: unknown }).code === 'string';

const SERIAL_LOW = 61;
const SERIAL_HIGH = 2958465;

// ---------------------------------------------------------------- workbook

interface Cell {
  ref: string;
  col: number;
  row: number;
  content: string;
}

function parseWorkbook(text: string): Cell[] {
  const cells: Cell[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const tab = line.indexOf('\t');
    const m = /^([A-Z])([1-9]\d{0,2})$/.exec(line.slice(0, tab));
    if (tab < 0 || m === null) throw new Error('bad workbook line: ' + JSON.stringify(line.slice(0, 40)));
    cells.push({ ref: m[0], col: m[1].charCodeAt(0) - 64, row: Number(m[2]), content: line.slice(tab + 1) });
  }
  return cells;
}

function constantOf(content: string): Value {
  if (content.startsWith("'")) return content.slice(1);
  if (content === 'TRUE') return true;
  if (content === 'FALSE') return false;
  if (/^-?\d+(\.\d+)?$/.test(content)) return Number(content);
  return content;
}

// ---------------------------------------------------------------- tokenizer

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'ref'; v: string }
  | { t: 'word'; v: string }
  | { t: 'op'; v: string };

const TOKEN_RE =
  /\s*(?:(\d+(?:\.\d+)?)|("(?:[^"]|"")*")|(\$?[A-Z]\$?[1-9]\d{0,2}(?::\$?[A-Z]\$?[1-9]\d{0,2})?)(?![A-Za-z0-9_.(])|([A-Za-z_][A-Za-z0-9_.]*)|(<>|<=|>=|[-+*/^&=<>%(),]))/y;

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let at = 0;
  while (at < src.length) {
    if (/^\s*$/.test(src.slice(at))) break;
    TOKEN_RE.lastIndex = at;
    const m = TOKEN_RE.exec(src);
    if (m === null) throw new SyntaxError('no token at ' + at + ' of ' + JSON.stringify(src));
    at = TOKEN_RE.lastIndex;
    if (m[1] !== undefined) out.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 'str', v: m[2].slice(1, -1).replaceAll('""', '"') });
    else if (m[3] !== undefined) out.push({ t: 'ref', v: m[3].replaceAll('$', '') });
    else if (m[4] !== undefined) out.push({ t: 'word', v: m[4].toUpperCase() });
    else out.push({ t: 'op', v: m[5] });
  }
  return out;
}

// ---------------------------------------------------------------- parser

type Node =
  | { k: 'lit'; v: number | string | boolean }
  | { k: 'ref'; c: number; r: number }
  | { k: 'range'; c1: number; r1: number; c2: number; r2: number }
  | { k: 'name'; v: string }
  | { k: 'fn'; name: string; args: Node[] }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'neg'; op: string; a: Node }
  | { k: 'pct'; a: Node };

const cellOf = (s: string): { c: number; r: number } => ({ c: s.charCodeAt(0) - 64, r: Number(s.slice(1)) });

function parseFormula(src: string): Node {
  const ts = tokenize(src);
  let i = 0;
  const isOp = (v: string): boolean => ts[i] !== undefined && ts[i].t === 'op' && ts[i].v === v;
  const expect = (v: string): void => {
    if (!isOp(v)) throw new SyntaxError('expected ' + v + ' in ' + JSON.stringify(src));
    i++;
  };
  const chain = (next: () => Node, ops: string[]): (() => Node) => () => {
    let a = next();
    while (ts[i] !== undefined && ts[i].t === 'op' && ops.includes(ts[i].v)) {
      const op = ts[i++].v;
      a = { k: 'bin', op, a, b: next() };
    }
    return a;
  };
  const primary = (): Node => {
    const t = ts[i++];
    if (t === undefined) throw new SyntaxError('unexpected end of ' + JSON.stringify(src));
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'ref') {
      const parts = t.v.split(':');
      if (parts.length === 1) return { k: 'ref', ...cellOf(parts[0]) };
      const a = cellOf(parts[0]);
      const b = cellOf(parts[1]);
      return {
        k: 'range',
        c1: Math.min(a.c, b.c),
        r1: Math.min(a.r, b.r),
        c2: Math.max(a.c, b.c),
        r2: Math.max(a.r, b.r),
      };
    }
    if (t.t === 'word') {
      if (isOp('(')) {
        i++;
        const args: Node[] = [];
        if (!isOp(')')) {
          args.push(comparison());
          while (isOp(',')) {
            i++;
            args.push(comparison());
          }
        }
        expect(')');
        return { k: 'fn', name: t.v, args };
      }
      if (t.v === 'TRUE' || t.v === 'FALSE') return { k: 'lit', v: t.v === 'TRUE' };
      return { k: 'name', v: t.v };
    }
    if (t.t === 'op' && t.v === '(') {
      const e = comparison();
      expect(')');
      return e;
    }
    throw new SyntaxError('unexpected ' + t.v + ' in ' + JSON.stringify(src));
  };
  const unary = (): Node => {
    if (isOp('-') || isOp('+')) {
      const op = ts[i++].v;
      return { k: 'neg', op, a: unary() };
    }
    return primary();
  };
  const percent = (): Node => {
    let a = unary();
    while (isOp('%')) {
      i++;
      a = { k: 'pct', a };
    }
    return a;
  };
  const power = chain(percent, ['^']);
  const product = chain(power, ['*', '/']);
  const sum = chain(product, ['+', '-']);
  const concat = chain(sum, ['&']);
  const comparison = chain(concat, ['=', '<>', '<', '>', '<=', '>=']);
  const tree = comparison();
  if (ts[i] !== undefined) throw new SyntaxError('trailing ' + ts[i].v + ' in ' + JSON.stringify(src));
  return tree;
}

// ---------------------------------------------------------------- dates

// Proleptic Gregorian day numbers (Howard Hinnant's algorithms); 1970-01-01 is day 0.
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const mp = m + (m > 2 ? -3 : 9);
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function civilFromDays(z: number): [number, number, number] {
  const zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

// Serial 0 is 1899-12-30, so serial 61 is 1900-03-01, matching Excel.
const EPOCH_DAY = daysFromCivil(1899, 12, 30);

// ---------------------------------------------------------------- the sheet

interface Entry {
  cell: Cell;
  formula: boolean;
  ast: Node | null;
  value: Value | undefined;
}

const keyOf = (c: number, r: number): number => r * 32 + c;

function collectNames(n: Node, singles: Node[], rects: Node[]): void {
  if (n.k === 'ref') singles.push(n);
  else if (n.k === 'range') rects.push(n);
  else if (n.k === 'bin') {
    collectNames(n.a, singles, rects);
    collectNames(n.b, singles, rects);
  } else if (n.k === 'neg' || n.k === 'pct') collectNames(n.a, singles, rects);
  else if (n.k === 'fn') for (const a of n.args) collectNames(a, singles, rects);
}

function makeSheet(cells: Cell[]): { valueOf: (ref: string) => Value } {
  const at = new Map<number, Entry>();
  const astCache = new Map<string, Node>();
  for (const cell of cells) {
    const formula = cell.content.startsWith('=');
    let ast: Node | null = null;
    if (formula) {
      const src = cell.content.slice(1);
      const hit = astCache.get(src);
      if (hit === undefined) {
        ast = parseFormula(src);
        astCache.set(src, ast);
      } else ast = hit;
    }
    at.set(keyOf(cell.col, cell.row), {
      cell,
      formula,
      ast,
      value: formula ? undefined : constantOf(cell.content),
    });
  }

  // Static reference graph; Tarjan SCCs find every formula cell on a cycle.
  const formulas = [...at.values()].filter((x) => x.formula);
  const deps = new Map<Entry, Entry[]>();
  for (const f of formulas) {
    const singles: Node[] = [];
    const rects: Node[] = [];
    collectNames(f.ast as Node, singles, rects);
    const out = new Set<Entry>();
    for (const s of singles) {
      if (s.k !== 'ref') continue;
      const g = at.get(keyOf(s.c, s.r));
      if (g !== undefined && g.formula) out.add(g);
    }
    for (const q of rects) {
      if (q.k !== 'range') continue;
      for (const g of formulas) {
        if (g.cell.col >= q.c1 && g.cell.col <= q.c2 && g.cell.row >= q.r1 && g.cell.row <= q.r2) out.add(g);
      }
    }
    deps.set(f, [...out]);
  }
  const circular = new Set<Entry>();
  {
    let n = 0;
    const index = new Map<Entry, number>();
    const low = new Map<Entry, number>();
    const stack: Entry[] = [];
    const onStack = new Set<Entry>();
    const visit = (v: Entry): void => {
      index.set(v, n);
      low.set(v, n);
      n++;
      stack.push(v);
      onStack.add(v);
      for (const w of deps.get(v) as Entry[]) {
        if (!index.has(w)) {
          visit(w);
          low.set(v, Math.min(low.get(v) as number, low.get(w) as number));
        } else if (onStack.has(w)) {
          low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
        }
      }
      if (low.get(v) === index.get(v)) {
        const comp: Entry[] = [];
        let w: Entry | undefined;
        do {
          w = stack.pop() as Entry;
          onStack.delete(w);
          comp.push(w);
        } while (w !== v);
        const selfEdge = (deps.get(v) as Entry[]).includes(v);
        if (comp.length > 1 || selfEdge) for (const x of comp) circular.add(x);
      }
    };
    for (const f of formulas) if (!index.has(f)) visit(f);
  }

  const finite = (x: number): Value => (Number.isFinite(x) ? x : ERR('#NUM!'));

  const cellValue = (c: number, r: number): Value => {
    const x = at.get(keyOf(c, r));
    if (x === undefined) return null;
    if (!x.formula) return x.value as Value;
    if (circular.has(x)) return ERR('#CIRC!');
    if (x.value === undefined) x.value = settle(evalNode(x.ast as Node));
    return x.value;
  };

  // A formula's raw value: a blank read stays null here, settled to 0 at the cell.
  const settle = (v: Value | undefined): Value => (v === null ? 0 : v === undefined ? ERR('#VALUE!') : v);

  const NUM_TEXT_RE = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%?)\s*$/;
  const toNum = (v: Value): Value => {
    if (typeof v === 'number') return v;
    if (v === null) return 0;
    if (isErr(v)) return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const m = NUM_TEXT_RE.exec(v);
    if (m === null) return ERR('#VALUE!');
    return m[2] === '%' ? Number(m[1]) / 100 : Number(m[1]);
  };
  const numText = (n: number): string => {
    if (n === 0) return '0';
    return String(Number(n.toPrecision(15)));
  };
  const toText = (v: Value): Value => {
    if (typeof v === 'string') return v;
    if (v === null) return '';
    if (isErr(v)) return v;
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return numText(v);
  };
  const toBool = (v: Value): Value => {
    if (typeof v === 'boolean') return v;
    if (isErr(v)) return v;
    if (v === null) return false;
    if (typeof v === 'number') return v !== 0;
    const u = v.toUpperCase();
    if (u === 'TRUE') return true;
    if (u === 'FALSE') return false;
    return ERR('#VALUE!');
  };
  const rankOf = (v: Value): number => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  const blankAs = (v: Value): Value => (typeof v === 'number' ? 0 : typeof v === 'string' ? '' : false);
  // -1, 0 or 1: numbers, then text case-folded, then FALSE and TRUE.
  const order = (a: Value, b: Value): number => {
    if (a === null) a = b === null ? null : blankAs(b);
    if (b === null) b = blankAs(a);
    if (a === null) return 0;
    const ra = rankOf(a);
    const rb = rankOf(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    if (ra === 1) {
      const la = (a as string).toLowerCase();
      const lb = (b as string).toLowerCase();
      return la < lb ? -1 : la > lb ? 1 : 0;
    }
    const x = Number(a);
    const y = Number(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const sameType = (a: Value, b: Value): boolean =>
    a !== null && b !== null && !isErr(a) && !isErr(b) && rankOf(a) === rankOf(b);

  type Rect = { c1: number; r1: number; c2: number; r2: number };
  const rectOf = (node: Node): Rect | null => {
    if (node.k === 'range') return node;
    if (node.k === 'ref') return { c1: node.c, r1: node.r, c2: node.c, r2: node.r };
    return null;
  };
  const cellsOf = (q: Rect): Value[] => {
    const out: Value[] = [];
    for (let r = q.r1; r <= q.r2; r++) for (let c = q.c1; c <= q.c2; c++) out.push(cellValue(c, r));
    return out;
  };
  // The numbers SUM / AVERAGE / MIN / MAX read: a reference's numbers, a value coerced.
  const numbers = (args: Node[]): Value | number[] => {
    const out: number[] = [];
    for (const a of args) {
      const q = rectOf(a);
      if (q !== null) {
        for (const v of cellsOf(q)) {
          if (isErr(v)) return v;
          if (typeof v === 'number') out.push(v);
        }
      } else {
        const v = toNum(evalNode(a));
        if (isErr(v)) return v;
        out.push(v as number);
      }
    }
    return out;
  };
  // The position (0-based) MATCH and VLOOKUP find for v in list by type t, -1 when none.
  const lookup = (v: Value, list: Value[], t: number): number => {
    let found = -1;
    for (let k = 0; k < list.length; k++) {
      const x = list[k];
      if (!sameType(x, v)) continue;
      const o = order(x, v);
      if (t === 0) {
        if (o === 0) return k;
      } else if (t === 1 ? o <= 0 : o >= 0) found = k;
      else break;
    }
    return found;
  };
  const whole = (v: Value): Value => (isErr(v) ? v : Math.trunc(v as number));
  const arity = (args: Node[], lo: number, hi: number): boolean => args.length >= lo && args.length <= hi;

  const side = (args: Node[], left: boolean): Value => {
    if (!arity(args, 1, 2)) return ERR('#VALUE!');
    const t = toText(evalNode(args[0]));
    if (isErr(t)) return t;
    const n = args.length === 2 ? whole(toNum(evalNode(args[1]))) : 1;
    if (isErr(n)) return n;
    if ((n as number) < 0) return ERR('#VALUE!');
    const s = t as string;
    return left ? s.slice(0, n as number) : (n as number) === 0 ? '' : s.slice(-(n as number));
  };
  const datePart = (args: Node[], k: number): Value => {
    if (!arity(args, 1, 1)) return ERR('#VALUE!');
    let n = toNum(evalNode(args[0]));
    if (isErr(n)) return n;
    n = Math.floor(n as number);
    if ((n as number) < SERIAL_LOW || (n as number) > SERIAL_HIGH) return ERR('#NUM!');
    return civilFromDays((n as number) + EPOCH_DAY)[k];
  };

  const FUNCTIONS: Record<string, (args: Node[]) => Value> = {
    SUM: (args) => {
      const xs = numbers(args);
      if (isErr(xs)) return xs;
      let s = 0;
      for (const x of xs) s += x;
      return finite(s);
    },
    AVERAGE: (args) => {
      const xs = numbers(args);
      if (isErr(xs)) return xs;
      if (xs.length === 0) return ERR('#DIV/0!');
      let s = 0;
      for (const x of xs) s += x;
      return finite(s / xs.length);
    },
    MIN: (args) => {
      const xs = numbers(args);
      if (isErr(xs)) return xs;
      let m = xs.length === 0 ? 0 : xs[0];
      for (const x of xs) if (x < m) m = x;
      return m;
    },
    MAX: (args) => {
      const xs = numbers(args);
      if (isErr(xs)) return xs;
      let m = xs.length === 0 ? 0 : xs[0];
      for (const x of xs) if (x > m) m = x;
      return m;
    },
    COUNT: (args) => {
      let n = 0;
      for (const a of args) {
        const q = rectOf(a);
        if (q !== null) {
          for (const v of cellsOf(q)) if (typeof v === 'number') n++;
          continue;
        }
        const v = evalNode(a);
        if (typeof v === 'number') n++;
        else if (typeof v === 'boolean' || (typeof v === 'string' && !isErr(toNum(v)))) n++;
      }
      return n;
    },
    IF: (args) => {
      if (!arity(args, 2, 3)) return ERR('#VALUE!');
      const c = toBool(evalNode(args[0]));
      if (isErr(c)) return c;
      if (c) return evalNode(args[1]);
      return args.length === 3 ? evalNode(args[2]) : false;
    },
    VLOOKUP: (args) => {
      if (!arity(args, 3, 4)) return ERR('#VALUE!');
      const v = evalNode(args[0]);
      if (isErr(v)) return v;
      if (v === null) return ERR('#N/A');
      const q = rectOf(args[1]);
      if (q === null) return ERR('#VALUE!');
      const col = whole(toNum(evalNode(args[2])));
      if (isErr(col)) return col;
      const approx = args.length === 4 ? toBool(evalNode(args[3])) : true;
      if (isErr(approx)) return approx;
      if ((col as number) < 1) return ERR('#VALUE!');
      if ((col as number) > q.c2 - q.c1 + 1) return ERR('#REF!');
      const keys = cellsOf({ c1: q.c1, r1: q.r1, c2: q.c1, r2: q.r2 });
      const k = lookup(v, keys, approx ? 1 : 0);
      if (k < 0) return ERR('#N/A');
      return cellValue(q.c1 + (col as number) - 1, q.r1 + k);
    },
    INDEX: (args) => {
      if (!arity(args, 2, 3)) return ERR('#VALUE!');
      const q = rectOf(args[0]);
      if (q === null) return ERR('#VALUE!');
      let row = whole(toNum(evalNode(args[1])));
      if (isErr(row)) return row;
      let col: Value = 1;
      if (args.length === 3) {
        col = whole(toNum(evalNode(args[2])));
        if (isErr(col)) return col;
      } else if (q.r1 === q.r2 && q.c2 > q.c1) {
        col = row;
        row = 1;
      }
      if ((row as number) < 1 || (col as number) < 1) return ERR('#VALUE!');
      if ((row as number) > q.r2 - q.r1 + 1 || (col as number) > q.c2 - q.c1 + 1) return ERR('#REF!');
      return cellValue(q.c1 + (col as number) - 1, q.r1 + (row as number) - 1);
    },
    MATCH: (args) => {
      if (!arity(args, 2, 3)) return ERR('#VALUE!');
      const v = evalNode(args[0]);
      if (isErr(v)) return v;
      if (v === null) return ERR('#N/A');
      const q = rectOf(args[1]);
      if (q === null) return ERR('#VALUE!');
      let t = 1;
      if (args.length === 3) {
        const tv = whole(toNum(evalNode(args[2])));
        if (isErr(tv)) return tv;
        t = Math.sign(tv as number);
      }
      if (q.r1 !== q.r2 && q.c1 !== q.c2) return ERR('#N/A');
      const k = lookup(v, cellsOf(q), t);
      return k < 0 ? ERR('#N/A') : k + 1;
    },
    CONCAT: (args) => {
      let s = '';
      for (const a of args) {
        const q = rectOf(a);
        for (const v of q !== null ? cellsOf(q) : [evalNode(a)]) {
          const t = toText(v);
          if (isErr(t)) return t;
          s += t;
        }
      }
      return s;
    },
    LEFT: (args) => side(args, true),
    RIGHT: (args) => side(args, false),
    LEN: (args) => {
      if (!arity(args, 1, 1)) return ERR('#VALUE!');
      const t = toText(evalNode(args[0]));
      return isErr(t) ? t : (t as string).length;
    },
    DATE: (args) => {
      if (!arity(args, 3, 3)) return ERR('#VALUE!');
      const p: number[] = [];
      for (const a of args) {
        const x = whole(toNum(evalNode(a)));
        if (isErr(x)) return x;
        p.push(x as number);
      }
      const [y, m, d] = p;
      if (y < 1900 || y > 9999) return ERR('#NUM!');
      const months = y * 12 + (m - 1);
      const yy = Math.floor(months / 12);
      const serial = daysFromCivil(yy, months - yy * 12 + 1, 1) + (d - 1) - EPOCH_DAY;
      if (serial < SERIAL_LOW || serial > SERIAL_HIGH) return ERR('#NUM!');
      return serial;
    },
    YEAR: (args) => datePart(args, 0),
    MONTH: (args) => datePart(args, 1),
    DAY: (args) => datePart(args, 2),
  };

  function binary(op: string, a: Value, b: Value): Value {
    if (op === '&') {
      const s = toText(a);
      if (isErr(s)) return s;
      const t = toText(b);
      return isErr(t) ? t : (s as string) + (t as string);
    }
    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      if (isErr(a)) return a;
      if (isErr(b)) return b;
      const o = order(a, b);
      return op === '='
        ? o === 0
        : op === '<>'
          ? o !== 0
          : op === '<'
            ? o < 0
            : op === '>'
              ? o > 0
              : op === '<='
                ? o <= 0
                : o >= 0;
    }
    const x = toNum(a);
    if (isErr(x)) return x;
    const y = toNum(b);
    if (isErr(y)) return y;
    const xn = x as number;
    const yn = y as number;
    if (op === '+') return finite(xn + yn);
    if (op === '-') return finite(xn - yn);
    if (op === '*') return finite(xn * yn);
    if (op === '/') return yn === 0 ? ERR('#DIV/0!') : finite(xn / yn);
    if (xn === 0 && yn === 0) return ERR('#NUM!');
    if (xn === 0 && yn < 0) return ERR('#DIV/0!');
    const p = Math.pow(xn, yn);
    return Number.isNaN(p) ? ERR('#NUM!') : finite(p);
  }

  // A node's value in a value context (a range there is #VALUE!).
  function evalNode(n: Node): Value {
    switch (n.k) {
      case 'lit':
        return n.v;
      case 'ref':
        return cellValue(n.c, n.r);
      case 'range':
        return ERR('#VALUE!');
      case 'name':
        return ERR('#NAME?');
      case 'neg': {
        if (n.op === '+') return evalNode(n.a);
        const x = toNum(evalNode(n.a));
        return isErr(x) ? x : (x as number) === 0 ? 0 : -(x as number);
      }
      case 'pct': {
        const x = toNum(evalNode(n.a));
        return isErr(x) ? x : (x as number) / 100;
      }
      case 'fn': {
        const f = FUNCTIONS[n.name];
        return f === undefined || !Object.hasOwn(FUNCTIONS, n.name) ? ERR('#NAME?') : f(n.args);
      }
      case 'bin': {
        // Operators take the left operand's error before looking at the right:
        // evaluate left first; if it is an error, return it without touching right.
        // (Right is evaluated lazily where it matters: errors on the right surface
        // in the same order through toNum / toText / order below.)
        const a = evalNode(n.a);
        if (n.op === '&' || n.op === '=' || n.op === '<>' || n.op === '<' || n.op === '>' || n.op === '<=' || n.op === '>=') {
          if (isErr(a)) return a;
          const b = evalNode(n.b);
          return binary(n.op, a, b);
        }
        if (isErr(a)) return a;
        const b = evalNode(n.b);
        return binary(n.op, a, b);
      }
    }
  }

  return {
    valueOf: (ref: string) => {
      const { c, r } = cellOf(ref);
      return cellValue(c, r);
    },
  };
}

// ---------------------------------------------------------------- answers

function formatValue(v: Value): string {
  if (isErr(v)) return v.code;
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v === null) return '0';
  return String(v === 0 ? 0 : v);
}

function evaluateWorkbook(text: string): string {
  const cells = parseWorkbook(text);
  const sheet = makeSheet(cells);
  const lines: string[] = [];
  for (const x of cells) {
    if (!x.content.startsWith('=')) continue;
    lines.push(x.ref + '\t' + formatValue(sheet.valueOf(x.ref)));
  }
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- main

const IN_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(IN_DIR).sort()) {
  mkdirSync(join(OUT_DIR, id), { recursive: true });
  writeFileSync(join(OUT_DIR, id, 'values.txt'), evaluateWorkbook(readFileSync(join(IN_DIR, id, 'workbook.txt'), 'utf8')));
}
