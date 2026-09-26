// Formats results for people (the report, the dry run) and for programs (JSON). Every word printed comes from the
// input files or from the fixed text in this file; Jev returns only probabilities.
import { estimatePlan, PRICE_PER_MILLION } from "./check.mjs";
import { ageText } from "./dates.mjs";
import { KIND_OPTIONS, QUESTION_SUFFIXES } from "./questions.mjs";

const KIND_NAMES = {
  version: "version",
  price: "price",
  date_or_deadline: "date or deadline",
  statistic: "statistic",
  availability_or_status: "availability or status",
  person_or_role: "person or role",
  other: "other",
};
const KIND_ORDER = Object.keys(KIND_OPTIONS);
const LEVEL_NAMES = ["still true", "may have changed", "probably changed", "out of date"];

const REASONS = {
  unsure_steering: "may be written to steer a model",
  unsure_changes: "unclear whether it will go out of date",
  unsure_asof: "unclear whether it gives an as-of date",
  no_answer: "no answer from TypeSafe",
};

const CANDIDATE_LIMIT = 20;

const count = (n) => n.toLocaleString("en-US");
const plural = (n, word, many = `${word}s`) => `${count(n)} ${n === 1 ? word : many}`;
const p2 = (value) => value.toFixed(2);
const round6 = (value) => Math.round(value * 1e6) / 1e6;

/** Dollars, with enough decimals to show a cost that is usually a fraction of a cent. */
export function money(cost) {
  if (cost === 0) return "$0";
  if (cost < 0.0001) return "under $0.0001";
  return cost < 0.01 ? `$${cost.toFixed(4)}` : `$${cost.toFixed(2)}`;
}

/** The source and chunk id of a JSONL claim, for the parentheses after its place. */
const chunkText = (item) => (item.chunk ? [item.source !== item.file ? item.source : null, `chunk ${item.chunk}`].filter(Boolean).join(", ") : "");

/** Where a claim is: "pricing.md line 12", or for a JSONL chunk "chunks.jsonl line 3 (install.md, chunk install-2)". */
export function where(item) {
  const extra = chunkText(item);
  return `${item.file} line ${item.line}${extra ? ` (${extra})` : ""}`;
}

function kindText(kind, threshold) {
  const ranked = Object.entries(kind.probabilities)
    .filter(([, value]) => typeof value === "number")
    .sort((a, b) => b[1] - a[1] || KIND_ORDER.indexOf(a[0]) - KIND_ORDER.indexOf(b[0]));
  if (kind.confidence >= threshold) return `${KIND_NAMES[kind.choice] ?? kind.choice} ${p2(ranked[0]?.[1] ?? kind.confidence)}`;
  const shown = ranked.filter(([, value], i) => i === 0 || value >= 0.1).slice(0, 2);
  return `kind unclear (${shown.map(([name, value]) => `${KIND_NAMES[name] ?? name} ${p2(value)}`).join(", ")})`;
}

function outdatedText(outdated) {
  const levels = Object.entries(outdated.probabilities)
    .map(([level, value]) => [Number(level), value])
    .filter(([level, value]) => Number.isInteger(level) && typeof value === "number")
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  const shown = levels.filter(([, value], i) => i === 0 || value >= 0.1).slice(0, 2);
  const names = shown.map(([level, value]) => `${LEVEL_NAMES[level] ?? level} ${p2(value)}`).join(", ");
  return `out-of-date score ${outdated.score.toFixed(1)} of 3 (${names})`;
}

function documentText(document, today) {
  if (!document.date) return "document date unknown";
  const age = ageText(document.date, today);
  return `document ${document.date}, ${age === "dated after today" ? "after today" : `${age} old`}`;
}

function formatEntry(entry, { threshold, today, number }) {
  const { claim, answer } = entry;
  const head = [answer ? kindText(answer.kind, threshold) : null, entry.risk === null ? null : `risk ${p2(entry.risk)}`].filter(Boolean).join(", ");
  const reasons = entry.reasons.map((reason) => REASONS[reason] ?? reason).join("; ");
  const label = number === undefined ? "  " : `${String(number).padStart(3)}. `;
  const about = [chunkText(claim), documentText(entry.document, today)].filter(Boolean).join("; ");
  const lines = [
    `${label}${claim.file} line ${claim.line} (${about})${head ? `  ${head}` : ""}${reasons ? `; ${reasons}` : ""}`,
    `      "${claim.text}"`,
  ];
  if (answer) {
    lines.push(`      changes over time ${p2(answer.changes)} | as-of date ${p2(answer.asof)} | ${outdatedText(answer.outdated)}`);
  }
  return lines;
}

function steeringLines(item) {
  const how = item.by === "code" ? `kept away from TypeSafe: ${item.rule}` : `Jev: written to steer a model ${p2(item.probability)}`;
  return [`  ${where(item)}  ${how}`, `      "${item.text}"`];
}

/** The human-readable report: counts, the review list by risk, the claims to check by hand, and steering text. */
export function formatReport(result, meta) {
  const { summary, usage, threshold } = result;
  const cost = (usage.input_tokens * PRICE_PER_MILLION) / 1e6;
  const lines = [
    `stale-claims: ${plural(summary.candidates, "candidate claim")} in ${plural(meta.files, "file")} ` +
      `(${plural(summary.sentences, "sentence")} read), today ${meta.today}`,
    usage.requests
      ? `Model ${result.model}, ${plural(usage.requests, "request")}, ${count(usage.input_tokens)} input tokens ` +
        `(${cost < 0.0001 ? money(cost) : `about ${money(cost)}`}), threshold ${threshold}`
      : `Nothing was sent to TypeSafe, threshold ${threshold}`,
    "",
    `review ${summary.review}   check by hand ${summary.check}   dated ${summary.dated}   lasting ${summary.lasting}   steering ${summary.steering}`,
  ];
  const review = result.entries.filter((entry) => entry.verdict === "review");
  const check = result.entries.filter((entry) => entry.verdict === "check");
  if (review.length) {
    lines.push("", "Time-sensitive claims without an as-of date, highest risk first");
    review.forEach((entry, i) => lines.push(...formatEntry(entry, { threshold, today: meta.today, number: i + 1 })));
  }
  if (check.length) {
    lines.push("", "Check by hand: an answer was below the threshold");
    for (const entry of check) lines.push(...formatEntry(entry, { threshold, today: meta.today }));
  }
  if (result.steering.length) {
    lines.push("", "Text that reads like instructions to a model");
    for (const item of result.steering) lines.push(...steeringLines(item));
  }
  if (!review.length && !check.length && !result.steering.length) {
    lines.push("", summary.candidates ? "No claim to review." : "No sentence with a time signal was found.");
  }
  const undated = [...new Set(meta.documents.filter((document) => !document.date && document.claims.length).map((document) => document.source))];
  if (undated.length) {
    const names = undated.slice(0, 5).join(", ") + (undated.length > 5 ? ` and ${undated.length - 5} more` : "");
    lines.push(
      "",
      `${plural(undated.length, "document")} without a date (${names}): ${undated.length === 1 ? "its" : "their"} claims were judged without one. ` +
        "Add a date to the front matter or use --date-from.",
    );
  }
  for (const { file, reason } of meta.skipped) lines.push(`Skipped ${file}: ${reason}.`);
  if (review.length || check.length || result.steering.length) lines.push("");
  if (review.length) {
    lines.push(
      `review: confident answers (threshold ${threshold}) say the claim will go out of date and gives no date of its own.`,
      "Add an as-of date, move it to a page you keep current, or leave it out of the index.",
      "risk: the chance it changes over time, times the out-of-date score divided by 3.",
    );
  }
  if (check.length) lines.push("check by hand: at least one answer was below the threshold. Read these claims yourself.");
  if (result.steering.length) {
    lines.push("steering: text that tells a model what to do. It would also reach the model that answers from your index.");
  }
  return `${lines.join("\n")}\n`;
}

function claimJson(claim) {
  return {
    file: claim.file,
    line: claim.line,
    ...(claim.chunk ? { source: claim.source, chunk: claim.chunk } : {}),
    section: claim.section,
    text: claim.text,
    signals: claim.signals,
  };
}

function documentJson(document, today) {
  return {
    file: document.file,
    ...(document.kind === "jsonl" ? { source: document.source } : {}),
    date: document.date,
    date_source: document.dateSource,
    age: document.date ? ageText(document.date, today) : null,
    sentences: document.sentences,
    candidates: document.claims.length,
  };
}

/** The report as JSON: every claim with its verdict and raw probabilities, the documents and the steering text. */
export function toJson(result, meta) {
  const cost = (result.usage.input_tokens * PRICE_PER_MILLION) / 1e6;
  return {
    tool: "stale-claims",
    version: meta.version,
    today: meta.today,
    threshold: result.threshold,
    batch: meta.batch,
    date_from: meta.dateFrom,
    model: result.model,
    summary: { files: meta.files, ...result.summary, skipped: meta.skipped.length },
    usage: { ...result.usage, estimated_cost_usd: round6(cost) },
    notes: meta.notes,
    documents: meta.documents.map((document) => documentJson(document, meta.today)),
    claims: result.entries.map(({ claim, verdict, reasons, risk, answer }) => ({
      ...claimJson(claim),
      verdict,
      reasons,
      risk,
      answers: answer
        ? {
            changes_over_time: answer.changes,
            as_of_date: answer.asof,
            steering: answer.steer,
            kind: answer.kind,
            out_of_date: answer.outdated,
          }
        : null,
    })),
    steering: result.steering.map((item) => ({
      file: item.file,
      line: item.line,
      ...(item.chunk ? { source: item.source, chunk: item.chunk } : {}),
      text: item.text,
      found_by: item.by,
      ...(item.by === "code" ? { rule: item.rule } : { probability: item.probability }),
    })),
    skipped: meta.skipped,
  };
}

/** The request and position of the first claim with a heading, to show a full set of questions; else the first. */
function exampleTarget(plan) {
  for (const request of plan.requests) {
    const target = request.targets.find((t) => t.claim.section);
    if (target) return { request, target };
  }
  const request = plan.requests[0];
  return request ? { request, target: request.targets[0] } : null;
}

function questionLine(id, question) {
  const shape =
    question.type === "choice"
      ? `choice: ${Object.keys(question.criteria).join(", ")}`
      : question.type === "score"
        ? `score, ${question.criteria.length} levels`
        : "noul";
  return [`  ${id} (${shape})`, `    ${question.instructions}`];
}

/** What --dry-run prints: the documents and dates, the candidates, the token estimate and one claim's questions. */
export function formatDryRun(plan, meta) {
  const estimate = estimatePlan(plan);
  const { documents } = plan;
  const sentences = documents.reduce((sum, document) => sum + document.sentences, 0);
  const steering = documents.flatMap((document) => document.steering);
  const lines = [
    "Dry run: nothing was sent to TypeSafe.",
    "",
    `${plural(sentences, "sentence")} in ${plural(meta.files, "file")}, ${count(plan.claimCount)} with a time signal, today ${meta.today}`,
  ];
  const names = documents.map((document) => (document.kind === "jsonl" && document.source !== document.file ? `${document.file} (${document.source})` : document.file));
  const dates = documents.map((document) => (document.date ? `${document.date} (${document.dateSource})` : "no date"));
  const nameWidth = Math.max(...names.map((name) => name.length));
  const dateWidth = Math.max(...dates.map((date) => date.length));
  documents.slice(0, CANDIDATE_LIMIT).forEach((document, i) => {
    lines.push(
      `  ${names[i].padEnd(nameWidth)}  ${dates[i].padEnd(dateWidth)}  ${plural(document.sentences, "sentence")}, ${plural(document.claims.length, "candidate")}`,
    );
  });
  if (documents.length > CANDIDATE_LIMIT) lines.push(`  and ${plural(documents.length - CANDIDATE_LIMIT, "more document")}`);
  if (steering.length) {
    lines.push(`Kept away from TypeSafe: ${plural(steering.length, "passage")} that ${steering.length === 1 ? "reads" : "read"} like instructions to a model.`);
  }
  for (const { file, reason } of meta.skipped) lines.push(`Skipped ${file}: ${reason}.`);
  lines.push(
    "",
    `${plural(plan.requests.length, "request")} to ${meta.model}, about ${count(estimate.tokens)} input tokens ` +
      `(${money(estimate.cost)} at $${PRICE_PER_MILLION} per million)`,
  );
  const claims = documents.flatMap((document) => document.claims);
  if (claims.length) {
    lines.push("", `Candidates and their time signals${claims.length > CANDIDATE_LIMIT ? ` (the first ${CANDIDATE_LIMIT})` : ""}:`);
    for (const claim of claims.slice(0, CANDIDATE_LIMIT)) {
      lines.push(`  ${where(claim)}  ${claim.signals.join(", ")}`, `      "${claim.text}"`);
    }
    if (claims.length > CANDIDATE_LIMIT) lines.push(`  and ${plural(claims.length - CANDIDATE_LIMIT, "more candidate")}`);
  }
  const example = exampleTarget(plan);
  if (example) {
    const { request, target } = example;
    lines.push("", `Each claim gets five questions. For ${where(target.claim)}, which is \`claims[${target.at}]\` in its request:`);
    for (const suffix of QUESTION_SUFFIXES) {
      const id = `${target.key}_${suffix}`;
      lines.push(...questionLine(id, request.body.questions[id]));
    }
  }
  lines.push("", "Run with --dry-run --json to see every request body.");
  return `${lines.join("\n")}\n`;
}

/** What --dry-run --json prints: the estimate, the documents, the steering text and every request body. */
export function dryRunJson(plan, meta) {
  const estimate = estimatePlan(plan);
  const steering = plan.documents.flatMap((document) => document.steering);
  return {
    tool: "stale-claims",
    version: meta.version,
    dry_run: true,
    today: meta.today,
    batch: meta.batch,
    date_from: meta.dateFrom,
    model: meta.model,
    summary: {
      files: meta.files,
      documents: plan.documents.length,
      sentences: plan.documents.reduce((sum, document) => sum + document.sentences, 0),
      candidates: plan.claimCount,
      steering: steering.length,
      requests: plan.requests.length,
      skipped: meta.skipped.length,
    },
    estimated_input_tokens: estimate.tokens,
    estimated_cost_usd: round6(estimate.cost),
    notes: meta.notes,
    documents: plan.documents.map((document) => documentJson(document, meta.today)),
    steering: steering.map((item) => ({ file: item.file, line: item.line, text: item.text, rule: item.rule })),
    requests: plan.requests.map((request, i) => ({
      file: request.document.file,
      claims: request.targets.map(({ key, claim }) => ({ key, file: claim.file, line: claim.line })),
      estimated_tokens: estimate.perRequest[i],
      body: request.body,
    })),
    skipped: meta.skipped,
  };
}
