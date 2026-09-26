import assert from "node:assert/strict";
import test from "node:test";
import { ageText, lastUpdatedLine, parseDate, pickDate, readFrontMatter, readGitDates, yearNotes } from "../src/dates.mjs";

globalThis.fetch = () => {
  throw new Error("Tests must not use the network.");
};

test("dates: the formats docs use are read, impossible dates are not", () => {
  const cases = [
    ["2024-03-01", "2024-03-01"],
    ['"2024-03-01T10:00:00+02:00"', "2024-03-01"],
    ["2024/3/9", "2024-03-09"],
    ["2024-03", "2024-03-01"],
    ["March 3, 2024", "2024-03-03"],
    ["Sept 3rd 2024", "2024-09-03"],
    ["3 March 2024", "2024-03-03"],
    ["March 2024", "2024-03-01"],
    ["2024-02-30", null],
    ["soon", null],
    ["Monday 2024", null],
  ];
  for (const [text, date] of cases) assert.equal(parseDate(text), date, text);
});

test("front matter: YAML and TOML are read; an updated date wins over a published date", () => {
  const yaml = readFrontMatter("---\ntitle: Pricing\ndate: 2021-01-05\nupdated: '2023-03-14' # checked\nnested:\n  updated: 2026-01-01\n---\nBody");
  assert.equal(yaml.end, 6);
  assert.deepEqual(pickDate(yaml.fields, "front matter"), { date: "2023-03-14", source: "front matter updated" });
  const toml = readFrontMatter('+++\ntitle = "Guide"\ndate = 2022-05-01T08:00:00Z\n+++\nBody');
  assert.deepEqual(pickDate(toml.fields, "front matter"), { date: "2022-05-01", source: "front matter date" });
  assert.equal(readFrontMatter("# No front matter\n---\n"), null);
  const both = new Map([
    ["lastmod", { key: "lastmod", value: "2024-01-01" }],
    ["last_reviewed", { key: "last_reviewed", value: "2025-06-30" }],
  ]);
  assert.deepEqual(pickDate(both, "JSONL field"), { date: "2025-06-30", source: "JSONL field last_reviewed" });
});

test("date arithmetic happens in code: document age, years named in a claim, a 'Last updated' line", () => {
  assert.equal(ageText("2023-03-14", "2026-09-26"), "3 years and 6 months");
  assert.equal(ageText("2025-11-02", "2026-09-26"), "10 months");
  assert.equal(ageText("2026-09-30", "2026-09-26"), "dated after today");
  assert.equal(ageText("2026-09-20", "2026-09-26"), "6 days");
  assert.equal(ageText("2025-09-26", "2026-09-26"), "1 year");
  assert.equal(ageText(null, "2026-09-26"), "unknown");
  assert.deepEqual(yearNotes("Planned for 2027; in 2024 and again in 2024, since 2026, not v2025.1 or $2023.", "2026-09-26"), [
    "2027: 1 year after today's year",
    "2024: 2 years before today's year",
    "2026: today's year",
  ]);
  assert.equal(lastUpdatedLine("Last updated on March 3, 2024 by the docs team"), "2024-03-03");
  assert.equal(lastUpdatedLine("Updated: 2025-01-15"), "2025-01-15");
  assert.equal(lastUpdatedLine("The price was updated in 2024 for every plan."), null);
});

test("git dates: one read-only git log, newest commit per file; a failure means no git dates", () => {
  const calls = [];
  const output = [
    "\x012026-05-04T10:00:00+02:00",
    "",
    "guide.md",
    "notes/faq.md",
    "",
    "\x012024-01-02T09:00:00Z",
    "",
    "guide.md",
    "old.md",
    "",
  ].join("\n");
  const dates = readGitDates("docs", {
    run: (args, cwd) => {
      calls.push({ args, cwd });
      return output;
    },
  });
  assert.deepEqual(Object.fromEntries(dates), { "guide.md": "2026-05-04", "notes/faq.md": "2026-05-04", "old.md": "2024-01-02" });
  assert.deepEqual(calls, [
    {
      args: ["-c", "core.quotepath=off", "log", "--no-renames", "--relative", "--name-only", "--format=%x01%aI", "--", "."],
      cwd: "docs",
    },
  ]);
  assert.equal(
    readGitDates("docs", {
      run: () => {
        throw new Error("fatal: not a git repository");
      },
    }),
    null,
  );
});
