// Dates in code, because Jev reads dates as text: each document's own date (front matter, HTML meta tags, JSONL
// fields, a "Last updated" line or git), the document's age on the day of the run, and how far each year a claim
// names is from today's year. Jev gets the results of this arithmetic as words; it never compares dates itself.
import { execFileSync } from "node:child_process";

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function monthNumber(name) {
  const word = name.toLowerCase().replace(/\.$/, "");
  if (word.length < 3) return 0;
  return MONTHS.findIndex((month) => month.startsWith(word)) + 1;
}

function isoDate(year, month, day) {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1) return null;
  return date.toISOString().slice(0, 10);
}

/**
 * Reads a date written as 2024-03-01, 2024-03-01T10:00:00Z, 2024/03/01, 2024-03, "March 1, 2024", "1 March 2024"
 * or "March 2024". Returns "YYYY-MM-DD" (the first of the month when no day is given) or null.
 */
export function parseDate(value) {
  const text = String(value ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
  let m = /^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:[T\s].*)?$/.exec(text);
  if (m) return isoDate(Number(m[1]), Number(m[2]), m[3] ? Number(m[3]) : 1);
  m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/.exec(text);
  if (m && monthNumber(m[1])) return isoDate(Number(m[3]), monthNumber(m[1]), Number(m[2]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text);
  if (m && monthNumber(m[2])) return isoDate(Number(m[3]), monthNumber(m[2]), Number(m[1]));
  m = /^([A-Za-z]{3,9})\.?,?\s+(\d{4})$/.exec(text);
  if (m && monthNumber(m[1])) return isoDate(Number(m[2]), monthNumber(m[1]), 1);
  return null;
}

/** A valid "YYYY-MM-DD" string, for --today and --date-from. */
export function isIsoDate(text) {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && parseDate(text) === text;
}

/** Today's date in UTC as "YYYY-MM-DD". */
export function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

// Keys that say when a document was last changed or checked; they win over keys that say when it was published.
const UPDATED_KEYS = [
  "updated",
  "last_updated",
  "lastupdated",
  "last-updated",
  "updated_at",
  "updatedat",
  "lastmod",
  "last_modified",
  "lastmodified",
  "last-modified",
  "modified",
  "modified_at",
  "date_modified",
  "datemodified",
  "last_reviewed",
  "lastreviewed",
  "last-reviewed",
  "reviewed",
  "revised",
];
const PUBLISHED_KEYS = [
  "date",
  "published",
  "published_at",
  "publishdate",
  "publish_date",
  "pubdate",
  "date_published",
  "datepublished",
  "created",
  "created_at",
  "date_created",
];

/**
 * Picks a document's date from its fields (a Map of lowercased key to { key, value }): the latest valid date among
 * the "updated" keys, else the latest among the "published" keys. Returns { date, source } or null; the source names
 * the key, after `label` ("front matter", "JSONL field").
 */
export function pickDate(fields, label) {
  for (const keys of [UPDATED_KEYS, PUBLISHED_KEYS]) {
    let best = null;
    for (const name of keys) {
      const field = fields.get(name);
      const date = field ? parseDate(field.value) : null;
      if (date && (!best || date > best.date)) best = { date, source: `${label} ${field.key}` };
    }
    if (best) return best;
  }
  return null;
}

/**
 * Reads YAML (between --- lines) or TOML (between +++ lines) front matter at the top of a file. Only top-level
 * `key: value` and `key = value` lines are read, which is enough for dates and a title. Returns
 * { fields, end } where `end` is the index of the closing line, or null when there is no front matter.
 */
export function readFrontMatter(text) {
  const lines = text.split("\n");
  const fence = lines[0]?.trim();
  if (fence !== "---" && fence !== "+++") return null;
  const pattern = fence === "---" ? /^([A-Za-z_][\w.-]*)[ \t]*:[ \t]*(.*)$/ : /^([A-Za-z_][\w.-]*)[ \t]*=[ \t]*(.*)$/;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    const closes = fence === "---" ? line === "---" || line === "..." : line === "+++";
    if (!closes) continue;
    const fields = new Map();
    for (const entry of lines.slice(1, i)) {
      const m = pattern.exec(entry);
      if (m && !fields.has(m[1].toLowerCase())) {
        fields.set(m[1].toLowerCase(), { key: m[1], value: m[2].replace(/\s+#.*$/, "").trim() });
      }
    }
    return { fields, end: i };
  }
  return null;
}

const LAST_UPDATED_START = /^\W*(?:page\s+)?(?:last\s+(?:updated|modified|reviewed|revised|edited|checked)|updated|reviewed|modified)\b/i;
const LAST_UPDATED_DATE =
  /(\d{4}-\d{1,2}-\d{1,2}|\d{4}\/\d{1,2}\/\d{1,2}|[A-Z][a-z]{2,8}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Z][a-z]{2,8}\.?,?\s+\d{4})/;

/**
 * The date in a "Last updated: March 3, 2024" line, which many docs sites print on every page. Returns "YYYY-MM-DD"
 * or null. Such a line is page metadata, not a claim, so the caller also leaves it out of the candidates.
 */
export function lastUpdatedLine(sentence) {
  if (sentence.length > 120 || !LAST_UPDATED_START.test(sentence)) return null;
  const m = LAST_UPDATED_DATE.exec(sentence);
  return m ? parseDate(m[1]) : null;
}

function monthsBetween(from, to) {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
}

const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How long before `today` a document dated `date` was written, in words: "2 years and 7 months", or "unknown". */
export function ageText(date, today) {
  if (!date) return "unknown";
  if (date > today) return "dated after today";
  const months = monthsBetween(date, today);
  if (months < 1) {
    const days = Math.round((Date.parse(today) - Date.parse(date)) / 86_400_000);
    return days === 0 ? "less than a day" : unit(days, "day");
  }
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years ? unit(years, "year") : "", rest ? unit(rest, "month") : ""].filter(Boolean).join(" and ");
}

// A four-digit year from 1980 to 2099 standing on its own: not part of a version (2024.1), a larger number
// (12,024 or 2,024), a price ($2024), a port (:2020), an issue number (#2021) or a decade (2020s).
const YEAR = /(?<![\w$\u20AC\u00A3\u00A5.,:#])(?:19[89]\d|20\d\d)(?![\w%]|[.,]\d)/g;

/** The years `text` names, each with its distance from today's year: ["2024: 2 years before today's year"]. */
export function yearNotes(text, today) {
  const current = Number(today.slice(0, 4));
  const seen = new Set();
  const notes = [];
  for (const m of text.matchAll(YEAR)) {
    const year = Number(m[0]);
    if (seen.has(year)) continue;
    seen.add(year);
    const gap = current - year;
    notes.push(
      gap === 0
        ? `${year}: today's year`
        : gap > 0
          ? `${year}: ${unit(gap, "year")} before today's year`
          : `${year}: ${unit(-gap, "year")} after today's year`,
    );
  }
  return notes;
}

/** Runs git read-only: no shell, no prompts, no optional locks. Throws when git fails or is missing. */
export function runGit(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
  });
}

/**
 * The author date of the last commit that changed each file, from one `git log` run in `cwd` (read-only). Returns a
 * Map of paths relative to `cwd`, with "/" separators, to "YYYY-MM-DD", or null when git is missing, `cwd` is not in
 * a repository or the repository has no commits. `run` is injectable so tests never start git.
 */
export function readGitDates(cwd, { pathspec = ".", run = runGit } = {}) {
  let out;
  try {
    out = run(["-c", "core.quotepath=off", "log", "--no-renames", "--relative", "--name-only", "--format=%x01%aI", "--", pathspec], cwd);
  } catch {
    return null;
  }
  const dates = new Map();
  for (const record of String(out).split("\x01")) {
    const [first, ...names] = record.split(/\r?\n/);
    const date = parseDate(first.trim());
    if (!date) continue;
    for (const name of names) {
      const file = name.trim();
      if (file && !dates.has(file)) dates.set(file, date);
    }
  }
  return dates;
}
