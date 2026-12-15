// Zero-dependency JSON + YAML subset parser for plans, reports, and workspace files.
// Rejects unsafe YAML directives (anchors, aliases, tags, block scalars) explicitly.
const sequence = /^-(?:\s+|$)/;
const mapping = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^'"[{][^:]*?):(?:\s+|$)/;

function invalid(line) {
  throw new Error('Invalid or unsupported YAML at line ' + line + '. Use JSON for complex values.');
}

function stripComment(s) {
  let quote;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) {
        if (quote === "'" && s[i + 1] === "'") i++;
        else quote = undefined;
      }
    } else if (c === '#' && (!i || /\s/.test(s[i - 1]))) return s.slice(0, i);
    else if ((c === "'" || c === '"') && (!i || /[\s[{: ,]/.test(s[i - 1]))) quote = c;
  }
  return s;
}

function scalar(s, line) {
  if (/^[!&*|>]/.test(s)) invalid(line);
  if (/^(?:null|~)$/i.test(s)) return null;
  if (/^(?:true|false)$/i.test(s)) return s.toLowerCase() === 'true';
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n))) return n;
  }
  return s;
}

function inline(s, line) {
  let i = 0;
  function peek() {
    while (i < s.length && /\s/.test(s[i])) i++;
    return s[i];
  }
  function word(key = false, flow = true) {
    const start = i;
    const first = s[i];
    if (first === '"' || first === "'") {
      i++;
      while (i < s.length) {
        const c = s[i++];
        if (first === '"' && c === '\\') {
          i++;
          continue;
        }
        if (c !== first) continue;
        if (first === "'" && s[i] === "'") {
          i++;
          continue;
        }
        if (first === "'") return s.slice(start + 1, i - 1).replaceAll("''", "'");
        try {
          return JSON.parse(s.slice(start, i));
        } catch {
          invalid(line);
        }
      }
      invalid(line);
    }
    while (i < s.length && !(flow && ',]}'.includes(s[i])) && !(key && s[i] === ':')) i++;
    const raw = s.slice(start, i).trim();
    if (!raw) invalid(line);
    return key ? raw : scalar(raw, line);
  }
  function value(depth) {
    const start = peek();
    if (start !== '[' && start !== '{') return word(false, depth > 0);
    const list = start === '[';
    const end = list ? ']' : '}';
    const items = [];
    i++;
    while (peek() !== end) {
      if (list) items.push(value(depth + 1));
      else {
        const key = word(true);
        if (peek() !== ':') invalid(line);
        i++;
        items.push([key, value(depth + 1)]);
      }
      if (peek() === end) break;
      if (peek() !== ',') invalid(line);
      i++;
    }
    i++;
    return list ? items : Object.fromEntries(items);
  }
  const result = value(0);
  if (peek() !== undefined) invalid(line);
  return result;
}

export function parseConfig(raw) {
  const source = String(raw ?? '').replace(/^\uFEFF/, '');
  try {
    return JSON.parse(source);
  } catch {}
  const rows = [];
  for (const [index, rawLine] of source.split(/\r?\n/).entries()) {
    const content = stripComment(rawLine).trimEnd();
    if (!content || (!rows.length && content === '---')) continue;
    if (/^\s*\t/.test(content)) invalid(index + 1);
    const text = content.trimStart();
    const indent = content.length - text.length;
    const dash = sequence.exec(text);
    const tail = dash && text.slice(dash[0].length);
    if (tail && mapping.test(tail)) {
      rows.push({ indent, text: '-', line: index + 1 });
      rows.push({ indent: indent + dash[0].length, text: tail, line: index + 1 });
    } else rows.push({ indent, text, line: index + 1 });
  }
  if (rows.at(-1)?.text === '...') rows.pop();
  if (!rows.length) return null;
  if (rows.length === 1 && !mapping.test(rows[0].text) && !sequence.test(rows[0].text)) {
    return inline(rows[0].text, rows[0].line);
  }
  let next = 0;
  function block(indent) {
    const list = sequence.test(rows[next].text);
    const entries = [];
    while (next < rows.length && rows[next].indent === indent) {
      const { text, line } = rows[next++];
      const match = (list ? sequence : mapping).exec(text);
      if (!match || list !== sequence.test(text)) invalid(line);
      const tail = text.slice(match[0].length);
      const child = rows[next];
      let value = null;
      if (tail) value = inline(tail, line);
      else if (
        child &&
        (child.indent > indent || (!list && child.indent === indent && sequence.test(child.text)))
      ) {
        value = block(child.indent);
      }
      if (list) entries.push(value);
      else {
        const key = match[1].trim();
        entries.push([/^['"]/.test(key) ? inline(key, line) : key, value]);
      }
      if (list && rows[next]?.indent === indent && !sequence.test(rows[next].text)) break;
    }
    return list ? entries : Object.fromEntries(entries);
  }
  const result = block(rows[0].indent);
  if (next !== rows.length) invalid(rows[next].line);
  return result;
}
