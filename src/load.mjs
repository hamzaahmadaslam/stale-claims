// Reads the input (a folder, one file, or a JSONL file of chunks), finds each document's date, splits the text into
// sentences, keeps the sentences with a time signal as candidate claims, and sets aside text that reads like
// instructions to a model. Nothing here talks to TypeSafe.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { lastUpdatedLine, parseDate, pickDate, readFrontMatter, readGitDates } from "./dates.mjs";
import { UserError } from "./errors.mjs";
import { steeringRule, timeSignals } from "./signals.mjs";
import { htmlBlocks, markdownBlocks, normalize, splitSentences } from "./text.mjs";

const KINDS = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".mdx": "markdown",
  ".txt": "text",
  ".html": "html",
  ".htm": "html",
  ".jsonl": "jsonl",
  ".ndjson": "jsonl",
};
export const EXTENSIONS = Object.keys(KINDS);
/** Files above this size are listed as skipped instead of read. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** A candidate longer than this is cut to this many characters around its first time signal. */
export const MAX_CLAIM_CHARS = 600;
/** Sentences with fewer words than this are not claims ("New!", "2024"). */
const MIN_WORDS = 3;

const kindOf = (file) => KINDS[path.extname(file).toLowerCase()];

/** Every supported file below `root`, skipping symbolic links, node_modules and folders whose names start with a dot. */
export function listFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && kindOf(entry.name)) found.push(full);
    }
  };
  walk(root);
  return found
    .map((full) => ({ full, file: path.relative(root, full).split(path.sep).join("/") }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** Cuts a long sentence to `max` characters around position `at`, at word boundaries, marking cuts with [...]. */
export function clipAround(text, at, max = MAX_CLAIM_CHARS) {
  if (text.length <= max) return text;
  let start = Math.max(0, Math.min(at - Math.floor(max / 3), text.length - max));
  let end = start + max;
  if (start > 0) start = text.indexOf(" ", start) + 1 || start;
  if (end < text.length) end = text.lastIndexOf(" ", end) > start ? text.lastIndexOf(" ", end) : end;
  return `${start > 0 ? "[...] " : ""}${text.slice(start, end).trim()}${end < text.length ? " [...]" : ""}`;
}

const newlinesBefore = (text, offset) => text.slice(0, offset).match(/\n/g)?.length ?? 0;
const wordCount = (text) => text.split(/\s+/).filter((word) => /[A-Za-z0-9]/.test(word)).length;

/**
 * Turns blocks of one document into sentences, candidates and steering flags. `at(line)` maps a line of the parsed
 * text to the line reported (the file's own line, or the JSONL line for a chunk).
 */
function readBlocks({ blocks, headings, comments }, { file, source, chunk, at }) {
  const claims = [];
  const steering = [];
  let sentences = 0;
  let pageDate = null;
  const flag = (line, text, rule) => steering.push({ file, source, chunk, line: at(line), text: clipAround(text, 0, 160), rule, by: "code" });

  for (const heading of headings) {
    const hit = steeringRule(heading.text);
    if (hit) flag(heading.line, heading.text, hit.rule);
  }
  for (const comment of comments) {
    const hit = steeringRule(comment.text);
    if (!hit) continue;
    const line = comment.line + newlinesBefore(comment.text, hit.index);
    const text = comment.text.slice(hit.index).replace(/\s+/g, " ").trim();
    flag(line, text, hit.rule);
  }
  for (const block of blocks) {
    const section = block.section && !steeringRule(block.section) ? block.section : null;
    for (const sentence of splitSentences(block.text)) {
      sentences++;
      const line = block.line + newlinesBefore(block.text, sentence.offset);
      const text = sentence.text.replace(/\s+/g, " ");
      const hit = steeringRule(text);
      if (hit) {
        flag(line, text, hit.rule);
        continue;
      }
      const updated = lastUpdatedLine(text);
      if (updated) {
        pageDate ??= updated;
        continue;
      }
      if (wordCount(text) < MIN_WORDS) continue;
      const found = timeSignals(text);
      if (!found) continue;
      claims.push({ file, source, chunk, line: at(line), section, text: clipAround(text, found.first), signals: found.signals });
    }
  }
  return { claims, steering, sentences, pageDate };
}

/** A document from a Markdown, text or HTML file. */
function readDocument(file, kind, raw) {
  const text = normalize(raw);
  let parsed;
  let metaDate = null;
  if (kind === "html") {
    parsed = htmlBlocks(text);
    metaDate = htmlDate(text);
  } else {
    const front = readFrontMatter(text);
    let body = text;
    let title = null;
    let titleLine = 1;
    if (front) {
      const lines = text.split("\n");
      titleLine = lines.findIndex((line, i) => i <= front.end && /^title[ \t]*[:=]/i.test(line)) + 1;
      for (let i = 0; i <= front.end; i++) lines[i] = "";
      body = lines.join("\n");
      metaDate = pickDate(front.fields, "front matter");
      title = parseTitle(front.fields.get("title")?.value);
    }
    parsed = markdownBlocks(body, { title, titleLine });
  }
  const read = readBlocks(parsed, { file, source: file, chunk: null, at: (line) => line });
  const date = metaDate ?? (read.pageDate ? { date: read.pageDate, source: 'a "Last updated" line' } : null);
  return { file, source: file, kind, date: date?.date ?? null, dateSource: date?.source ?? null, ...pick(read) };
}

const pick = ({ claims, steering, sentences }) => ({ claims, steering, sentences });

function parseTitle(value) {
  const title = String(value ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  return title ? title.slice(0, 150) : null;
}

const META_UPDATED = [
  "article:modified_time",
  "og:updated_time",
  "last-modified",
  "lastmod",
  "last_modified",
  "dcterms.modified",
  "dc.date.modified",
  "datemodified",
  "revised",
];
const META_PUBLISHED = ["article:published_time", "date", "dcterms.date", "dc.date", "dcterms.created", "datepublished", "pubdate", "publish_date"];

/** An HTML page's own date: meta tags first, then JSON-LD dateModified or datePublished. */
export function htmlDate(html) {
  const metas = new Map();
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = Object.fromEntries(
      [...tag[0].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map((a) => [a[1].toLowerCase(), a[3] ?? a[4] ?? a[5]]),
    );
    const name = (attrs.property ?? attrs.name ?? attrs.itemprop ?? attrs["http-equiv"] ?? "").toLowerCase();
    if (name && attrs.content && !metas.has(name)) metas.set(name, attrs.content);
  }
  for (const names of [META_UPDATED, META_PUBLISHED]) {
    let best = null;
    for (const name of names) {
      const date = metas.has(name) ? parseDate(metas.get(name)) : null;
      if (date && (!best || date > best.date)) best = { date, source: `meta ${name}` };
    }
    if (best) return best;
  }
  for (const key of ["dateModified", "datePublished"]) {
    let best = null;
    for (const m of html.matchAll(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`, "g"))) {
      const date = parseDate(m[1]);
      if (date && (!best || date > best.date)) best = { date, source: `JSON-LD ${key}` };
    }
    if (best) return best;
  }
  return null;
}

const firstString = (...values) => values.find((value) => typeof value === "string");
const firstName = (...values) => {
  const value = values.find((v) => typeof v === "string" || typeof v === "number");
  return value === undefined ? undefined : String(value);
};

function jsonlFields(row) {
  const fields = new Map();
  for (const object of [row, row.metadata]) {
    if (!object || typeof object !== "object" || Array.isArray(object)) continue;
    for (const [key, value] of Object.entries(object)) {
      if ((typeof value === "string" || typeof value === "number") && !fields.has(key.toLowerCase())) {
        fields.set(key.toLowerCase(), { key, value: String(value) });
      }
    }
  }
  return fields;
}

/**
 * Documents from a JSONL file of chunks, one JSON object per line: the text in "text", "page_content" or "content",
 * the source in "source", "metadata.source" or "metadata.file_name", the id in "id" or "chunk_id", and a date in
 * fields such as "updated", "lastmod" or "date" (at the top level or in "metadata"). Chunks with the same source and
 * date form one document.
 */
function readJsonl(file, raw) {
  const groups = new Map();
  normalize(raw)
    .split("\n")
    .forEach((line, i) => {
      if (!line.trim()) return;
      const where = `${file} line ${i + 1}`;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        throw new UserError(`${where} is not valid JSON.`);
      }
      if (!row || typeof row !== "object" || Array.isArray(row)) throw new UserError(`${where} is not a JSON object.`);
      const text = firstString(row.text, row.page_content, row.content);
      if (text === undefined) throw new UserError(`${where} has no "text" string (also accepted: "page_content" or "content").`);
      const source = firstName(row.source, row.metadata?.source, row.metadata?.file_name) ?? file;
      const chunk = firstName(row.id, row.chunk_id, row.metadata?.id) ?? `line ${i + 1}`;
      const fields = jsonlFields(row);
      const title = parseTitle(fields.get("title")?.value);
      const read = readBlocks(markdownBlocks(normalize(text), { title }), { file, source, chunk, at: () => i + 1 });
      const date = pickDate(fields, "JSONL field") ?? (read.pageDate ? { date: read.pageDate, source: 'a "Last updated" line' } : null);
      const key = `${source}\u0000${date?.date ?? ""}`;
      if (!groups.has(key)) {
        groups.set(key, { file, source, kind: "jsonl", date: date?.date ?? null, dateSource: date?.source ?? null, claims: [], steering: [], sentences: 0 });
      }
      const doc = groups.get(key);
      doc.claims.push(...read.claims);
      doc.steering.push(...read.steering);
      doc.sentences += read.sentences;
    });
  return [...groups.values()];
}

/**
 * Loads the input and returns { documents, files, skipped, notes }. Each document:
 * { file, source, kind, date, dateSource, sentences, claims: [{ file, source, chunk, line, section, text, signals }],
 *   steering: [{ file, source, chunk, line, text, rule, by }] }.
 * `dateFrom` is { mode: "metadata" }, { mode: "git" } or { mode: "fixed", date }. `gitRunner` replaces git in tests.
 */
export function loadInput(inputPath, { dateFrom = { mode: "metadata" }, gitRunner } = {}) {
  let stat;
  try {
    stat = statSync(inputPath);
  } catch {
    throw new UserError(`Cannot read ${inputPath}: there is no such file or folder.`);
  }
  let entries;
  let gitCwd;
  let gitPathspec = ".";
  if (stat.isDirectory()) {
    entries = listFiles(inputPath);
    if (!entries.length) throw new UserError(`${inputPath} has no ${EXTENSIONS.join(", ")} files.`);
    gitCwd = inputPath;
  } else if (stat.isFile() && kindOf(inputPath)) {
    entries = [{ full: inputPath, file: path.basename(inputPath) }];
    gitCwd = path.dirname(path.resolve(inputPath));
    gitPathspec = path.basename(inputPath);
  } else {
    throw new UserError(`${inputPath} is not a folder or a ${EXTENSIONS.join(", ")} file.`);
  }

  const documents = [];
  const skipped = [];
  const notes = [];
  for (const { full, file } of entries) {
    const size = statSync(full).size;
    if (size > MAX_FILE_BYTES) {
      skipped.push({ file, reason: "over 50 MB" });
      continue;
    }
    const raw = readFileSync(full, "utf8");
    const kind = kindOf(file);
    if (kind === "jsonl") documents.push(...readJsonl(file, raw));
    else documents.push(readDocument(file, kind, raw));
  }

  if (dateFrom.mode === "fixed") {
    for (const doc of documents) Object.assign(doc, { date: dateFrom.date, dateSource: "--date-from" });
  } else if (dateFrom.mode === "git") {
    const dates = readGitDates(gitCwd, { pathspec: gitPathspec, run: gitRunner });
    if (!dates) {
      notes.push("--date-from git: git is not installed or the input is not in a repository with commits; the documents' own dates were used.");
    } else {
      let missing = 0;
      for (const doc of documents) {
        if (doc.kind === "jsonl") continue;
        const date = dates.get(doc.file);
        if (date) Object.assign(doc, { date, dateSource: "last git commit" });
        else missing++;
      }
      if (missing) notes.push(`--date-from git: ${missing} file${missing === 1 ? " has" : "s have"} no commit; ${missing === 1 ? "its" : "their"} own date was used.`);
      if (documents.some((doc) => doc.kind === "jsonl")) notes.push("--date-from git does not apply to JSONL chunks; their own date fields were used.");
    }
  }
  return { documents, files: entries.length - skipped.length, skipped, notes };
}
