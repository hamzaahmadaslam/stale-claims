// Reads Markdown, plain text and HTML into blocks of prose that keep their line numbers, and splits blocks into
// sentences. Code blocks, scripts, styles, navigation and footers are left out. Each heading becomes the `section`
// of the text below it, and a table row becomes "Header: cell; Header: cell" so it can be read on its own.

/** Removes a byte order mark and turns Windows and old Mac line endings into \n. */
export function normalize(text) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * Rough token count: four characters per token for ASCII text, one token per character for anything else, so text
 * in other scripts is not underestimated.
 */
export function estimateTokens(text) {
  const s = String(text);
  let other = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) > 127) other++;
  return Math.ceil((s.length - other) / 4 + other);
}

/** A function from a character offset in `text` to its 1-based line number. */
export function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  euro: "\u20AC",
  pound: "\u00A3",
  yen: "\u00A5",
  cent: "\u00A2",
  times: "\u00D7",
  middot: "\u00B7",
  bull: "\u2022",
};

/** Decodes named and numeric HTML entities. */
export function decodeEntities(text) {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (match, code) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

const TAG = /<\/?[A-Za-z][\w:-]*(?:\s[^<>]*)?\/?>/g;

/** Markdown inline markup to plain text: link and image text kept, code kept without backticks, tags removed. */
export function cleanInline(text) {
  const code = [];
  const plain = text
    .replace(/(`+)(.+?)\1/g, (m, ticks, inner) => {
      code.push(inner.trim());
      return `\u0000${code.length - 1}\u0000`;
    })
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^)]*\))*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/<\/?(?:td|th|tr|p|div|li|br|hr|h[1-6]|table|thead|tbody|ul|ol|dt|dd|blockquote|section|article)\b[^>]*>/gi, " ")
    .replace(TAG, "")
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w])_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g, "$1$2")
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!|<>$])/g, "$1");
  return decodeEntities(plain.replace(/\u0000(\d+)\u0000/g, (m, n) => code[Number(n)]))
    .replace(/[ \t\u00A0]+/g, " ")
    .trim();
}

// Fences may be indented: MDX pages nest code blocks inside components, and an indented block is code either way.
const FENCE_OPEN = /^[ \t]*(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
const QUOTE = /^[ \t]*(?:>[ \t]?)+/;
const MDX_LINE = /^(?:import|export)\s.*(?:\bfrom\s+['"]|=|\{)/;
const JSX_TAG = /^[ \t]*<[A-Z][\w.]*/;
const MAX_SKIPPED_LINES = 1000;

/** How many brackets a line of code leaves open (negative when it closes more), ignoring quoted strings. */
function bracketDepth(line) {
  const code = line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, "");
  let depth = 0;
  for (const c of code) {
    if (c === "{" || c === "[" || c === "(") depth++;
    else if (c === "}" || c === "]" || c === ")") depth--;
  }
  return depth;
}

/**
 * Finds the ">" that ends a JSX opening tag, across lines: braces and quoted strings in its attributes are skipped.
 * Returns a function that takes the next piece of text and gives the index of that ">", or -1 when the tag goes on.
 */
function jsxTagEnd() {
  let depth = 0;
  let quote = null;
  return (text) => {
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\") i++;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth <= 0) return i;
    }
    return -1;
  };
}

function closesFence(line, open) {
  const m = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  return Boolean(m && m[1][0] === open[0] && m[1].length >= open.length);
}

const isTableSeparator = (line) => line.includes("|") && line.includes("-") && /^[\s|:-]+$/.test(line);

function tableCells(line) {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cleanInline(cell.trim()));
}

/** A table row as one readable line: "Plan: Pro; Price: $29 per month". Empty cells are left out. */
export function tableRow(header, cells) {
  return cells
    .map((cell, i) => (cell ? (header?.[i] ? `${header[i]}: ${cell}` : cell) : ""))
    .filter(Boolean)
    .join("; ");
}

/**
 * Splits Markdown (or plain text) into blocks: paragraphs, list items and table rows, each with its first line and
 * the heading above it. Fenced code, HTML comments, MDX import and export blocks and the attributes of JSX components
 * are left out; the comments are returned separately so they can be screened for text written to steer a model.
 * `section` starts as `title` when given, and the title is listed with the headings at `titleLine`.
 */
export function markdownBlocks(text, { title = null, titleLine = 1 } = {}) {
  const lines = text.split("\n");
  const blocks = [];
  const headings = title ? [{ line: titleLine, text: title }] : [];
  const comments = [];
  let section = title;
  let current = null;
  let fence = null;
  let table = null;
  let comment = null;
  let codeDepth = 0;
  let jsxTag = null;
  let skipped = 0;
  const flush = () => {
    while (current?.lines.length && !current.lines.at(-1)) current.lines.pop();
    if (current?.lines.length) blocks.push({ line: current.line, text: current.lines.join("\n"), section });
    current = null;
  };
  for (let i = 0; i < lines.length; i++) {
    let raw = lines[i];
    if (fence) {
      if (closesFence(raw, fence)) fence = null;
      continue;
    }
    // An MDX export block or a JSX tag that never closes (an unbalanced bracket, a "<Word" that is not JSX) stops
    // being skipped after MAX_SKIPPED_LINES, so it cannot hide the rest of the file.
    if (codeDepth > 0 && skipped++ < MAX_SKIPPED_LINES) {
      codeDepth += bracketDepth(raw);
      continue;
    }
    codeDepth = 0;
    if (jsxTag && skipped++ < MAX_SKIPPED_LINES) {
      const end = jsxTag(raw);
      if (end < 0) continue;
      jsxTag = null;
      raw = raw.slice(end + 1);
    } else {
      jsxTag = null;
      const jsx = JSX_TAG.exec(raw);
      const rest = jsx ? raw.slice(jsx[0].length) : "";
      if (jsx && (!rest.trim() || /^\s+[\w-]+\s*=|[={]/.test(rest))) {
        const scan = jsxTagEnd();
        if (scan(rest) < 0) {
          flush();
          jsxTag = scan;
          skipped = 0;
          continue;
        }
      }
    }
    if (comment) {
      const end = raw.indexOf("-->");
      if (end < 0) {
        comment.parts.push(raw);
        continue;
      }
      comment.parts.push(raw.slice(0, end));
      comments.push({ line: comment.line, text: comment.parts.join("\n") });
      comment = null;
      raw = raw.slice(end + 3);
    } else {
      const open = FENCE_OPEN.exec(raw);
      if (open) {
        flush();
        table = null;
        fence = open[1];
        continue;
      }
    }
    raw = raw.replace(/<!--([\s\S]*?)-->/g, (m, inner) => {
      comments.push({ line: i + 1, text: inner });
      return "";
    });
    const opens = raw.indexOf("<!--");
    if (opens >= 0) {
      comment = { line: i + 1, parts: [raw.slice(opens + 4)] };
      raw = raw.slice(0, opens);
    }
    if (!raw.trim()) {
      flush();
      table = null;
      continue;
    }
    if (MDX_LINE.test(raw)) {
      flush();
      codeDepth = Math.max(0, bracketDepth(raw));
      skipped = 0;
      continue;
    }
    if (table) {
      if (raw.includes("|")) {
        const text = tableRow(table.header, tableCells(raw));
        if (text) blocks.push({ line: i + 1, text, section });
        continue;
      }
      table = null;
    }
    if (raw.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flush();
      table = { header: tableCells(raw) };
      i++;
      continue;
    }
    const heading = HEADING.exec(raw);
    if (heading) {
      flush();
      section = cleanInline(heading[1] ?? "").slice(0, 150) || null;
      if (section) headings.push({ line: i + 1, text: section });
      continue;
    }
    if (SETEXT.test(raw) && current?.kind === "paragraph" && current.lines.length === 1) {
      section = current.lines[0].slice(0, 150) || null;
      if (section) headings.push({ line: current.line, text: section });
      current = null;
      continue;
    }
    if (THEMATIC_BREAK.test(raw)) {
      flush();
      continue;
    }
    let line = raw.replace(QUOTE, "");
    const item = LIST_ITEM.exec(line);
    if (item) {
      flush();
      current = { line: i + 1, lines: [], kind: "item" };
      line = line.slice(item[0].length);
    }
    const cleaned = cleanInline(line);
    if (!current) {
      if (!cleaned) continue;
      current = { line: i + 1, lines: [], kind: "paragraph" };
    }
    current.lines.push(cleaned);
  }
  flush();
  if (comment) comments.push({ line: comment.line, text: comment.parts.join("\n") });
  return { blocks, headings, comments };
}

// Elements whose text is not prose a reader would take as a claim: page metadata, code, navigation, footers and
// form controls. Their text is left out; their line breaks are kept so line numbers stay right.
const DROP_ELEMENTS = [
  "head",
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "math",
  "iframe",
  "object",
  "canvas",
  "nav",
  "footer",
  "select",
  "textarea",
  "pre",
  "button",
];
const BLOCK_TAGS =
  "p|div|section|article|main|header|aside|blockquote|figure|figcaption|ul|ol|li|dl|dt|dd|details|summary|br|hr|address|caption|center|form|fieldset|legend|label|body|html|tr|td|th|thead|tbody|tfoot|table";
const SEPARATOR = "\u2029";
const keepNewlines = (text) => text.replace(/[^\n]/g, "");
const collapse = (text) => decodeEntities(text.replace(TAG, " ")).replace(/\s+/g, " ").trim();

function tableRows(table, firstLine) {
  const rows = [];
  let header = null;
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table|$)/gi)) {
    const cells = [...row[1].matchAll(/<(t[hd])\b[^>]*>([\s\S]*?)(?=<\/?t[hd]\b|<\/tr|$)/gi)].map((cell) => ({
      head: cell[1].toLowerCase() === "th",
      text: collapse(cell[2]),
    }));
    if (!cells.length) continue;
    if (!header && cells.every((cell) => cell.head)) {
      header = cells.map((cell) => cell.text);
      continue;
    }
    const text = tableRow(header, cells.map((cell) => cell.text));
    if (text) rows.push({ line: firstLine + (table.slice(0, row.index).match(/\n/g)?.length ?? 0), text });
  }
  return rows;
}

/**
 * Splits an HTML page into blocks the way `markdownBlocks` does. The page's <title> is the section until the first
 * heading. Comments are returned separately, like Markdown comments.
 */
export function htmlBlocks(source) {
  const sourceLine = lineIndex(source);
  const comments = [];
  let html = source.replace(/<!--([\s\S]*?)(?:-->|$)/g, (match, inner, offset) => {
    comments.push({ line: sourceLine(offset), text: inner });
    return keepNewlines(match);
  });
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  const title = collapse(titleTag?.[1] ?? "").slice(0, 150) || null;
  const titleLine = titleTag ? html.slice(0, titleTag.index).split("\n").length : 1;
  html = html.replace(new RegExp(`<(${DROP_ELEMENTS.join("|")})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, "gi"), keepNewlines);

  const tables = [];
  html = html.replace(/<table\b[^>]*>[\s\S]*?<\/table\s*>/gi, (match, offset, whole) => {
    tables.push(tableRows(match, whole.slice(0, offset).split("\n").length));
    return `${SEPARATOR}\u0003${tables.length - 1}\u0003${SEPARATOR}${keepNewlines(match)}`;
  });
  html = html.replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/gi, (match, inner) => {
    return `${SEPARATOR}\u0001${inner.replace(/\n/g, " ")}${SEPARATOR}${keepNewlines(match)}`;
  });
  html = html.replace(new RegExp(`<\\/?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), (m) => SEPARATOR + keepNewlines(m));
  html = decodeEntities(html.replace(TAG, keepNewlines));

  const lineOf = lineIndex(html);
  const blocks = [];
  const headings = title ? [{ line: titleLine, text: title }] : [];
  let section = title;
  for (const segment of html.matchAll(/[^\u2029]+/g)) {
    for (const part of segment[0].matchAll(/(?:[^\n]|\n(?![ \t]*\n))+/g)) {
      const content = part[0].trim();
      if (!content) continue;
      const offset = segment.index + part.index + (part[0].length - part[0].trimStart().length);
      if (content.startsWith("\u0001")) {
        const heading = collapse(content.slice(1)).slice(0, 150);
        if (heading) {
          section = heading;
          headings.push({ line: lineOf(offset), text: heading });
        }
        continue;
      }
      const table = /^\u0003(\d+)\u0003$/.exec(content);
      if (table) {
        for (const row of tables[Number(table[1])]) blocks.push({ ...row, section });
        continue;
      }
      const text = content
        .split("\n")
        .map((line) => line.replace(/\s+/g, " ").trim())
        .join("\n");
      blocks.push({ line: lineOf(offset), text, section });
    }
  }
  return { blocks, headings, comments, title };
}

// Words that end with a full stop without ending the sentence.
const ABBREVIATIONS = new Set(
  (
    "e.g i.e etc vs approx incl no nos fig figs mr mrs ms dr prof sr jr inc ltd co corp llc jan feb mar apr jun jul aug " +
    "sep sept oct nov dec st mt ave u.s u.k e.u a.m p.m ca cf al ed eds vol vols pp ch sec est dept govt univ ref refs resp viz"
  ).split(" "),
);

/**
 * Splits prose into sentences at ".", "!" and "?" followed by a space and a capital letter, a digit or a currency
 * sign. Abbreviations ("e.g.", "Inc."), initials and decimals ("6.4") do not end a sentence. Returns
 * [{ offset, text }] with each sentence's offset in `text`.
 */
export function splitSentences(text) {
  const sentences = [];
  let start = 0;
  const push = (from, to) => {
    const piece = text.slice(from, to);
    const lead = piece.length - piece.trimStart().length;
    if (piece.trim()) sentences.push({ offset: from + lead, text: piece.trim() });
  };
  for (const m of text.matchAll(/([.!?]+)(["'\u201D\u2019)\]]*)(\s+)/g)) {
    const next = m.index + m[0].length;
    if (next >= text.length) break;
    const after = text.slice(next);
    if (m[1].includes(".") && !/^["'\u201C\u2018(\[]?[A-Z0-9$\u20AC\u00A3\u00A5]/.test(after)) continue;
    const word = /([A-Za-z][A-Za-z.]*)$/.exec(text.slice(start, m.index))?.[1];
    if (m[1] === "." && word && (ABBREVIATIONS.has(word.toLowerCase()) || /^[A-Z]$/.test(word))) continue;
    push(start, m.index + m[1].length + m[2].length);
    start = next;
  }
  push(start, text.length);
  return sentences;
}
