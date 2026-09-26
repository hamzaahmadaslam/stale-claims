// The command line: parses options, loads the input, and prints the report, the JSON or the dry run.
// main() takes its environment, output streams, clock and fetch as arguments, so tests run it without a network.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DEFAULT_BATCH, DEFAULT_THRESHOLD, DEFAULT_TIMEOUT_SECONDS, MAX_BATCH, planRequests, runPlan } from "./check.mjs";
import { isIsoDate, todayUtc } from "./dates.mjs";
import { UserError } from "./errors.mjs";
import { DEFAULT_MODEL, JevError } from "./jev.mjs";
import { loadInput } from "./load.mjs";
import { dryRunJson, formatDryRun, formatReport, toJson } from "./report.mjs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

export const USAGE = `Usage: stale-claims <folder | file> [options]

Finds claims that are true only for a while (versions, prices, dates, statistics, status, people and roles) and
give no as-of date, in Markdown, text, HTML or JSONL documents that are about to be indexed for retrieval.

Options:
  --threshold <p>        confidence needed to act on an answer, above 0.5 and up to 1 (default ${DEFAULT_THRESHOLD})
  --date-from <source>   where each document's date comes from: metadata (front matter, meta tags, JSONL fields),
                         git (the last commit that changed the file) or a date YYYY-MM-DD (default metadata)
  --today <YYYY-MM-DD>   judge the claims as of this date instead of today
  --batch <n>            claims per request, 1 to ${MAX_BATCH} (default ${DEFAULT_BATCH})
  --timeout <seconds>    time limit for each request (default ${DEFAULT_TIMEOUT_SECONDS})
  --json                 print JSON instead of the report
  --dry-run              print the candidates, the questions and a token estimate; send nothing
  -h, --help             show this help
  -v, --version          show the version

Environment:
  TYPESAFE_API_KEY     your TypeSafe API key (not needed for --dry-run)
  TYPESAFE_MODEL       the model to use (default ${DEFAULT_MODEL})

Exit codes: 0 nothing to review, 1 at least one claim to review or text that reads like instructions to a model,
2 error.
`;

function parseDateFrom(value) {
  const text = String(value ?? "metadata").trim().toLowerCase();
  if (text === "metadata" || text === "git") return { mode: text };
  if (isIsoDate(text)) return { mode: "fixed", date: text };
  throw new UserError(`--date-from must be metadata, git or a date written YYYY-MM-DD, not "${value}".`);
}

function parseOptions(argv, now) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        threshold: { type: "string" },
        "date-from": { type: "string" },
        today: { type: "string" },
        batch: { type: "string" },
        timeout: { type: "string" },
        json: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (error) {
    throw new UserError(`${error.message} Run stale-claims --help for the options.`);
  }
  const { values, positionals } = parsed;
  if (values.help || values.version) return { help: values.help, version: values.version };
  if (positionals.length !== 1) {
    throw new UserError("Give one folder or one Markdown, text, HTML or JSONL file to check. Run stale-claims --help for usage.");
  }
  const threshold = values.threshold === undefined ? DEFAULT_THRESHOLD : Number(values.threshold);
  if (!(threshold > 0.5 && threshold <= 1)) {
    throw new UserError(`--threshold must be a number above 0.5 and at most 1, not "${values.threshold}".`);
  }
  const batch = values.batch === undefined ? DEFAULT_BATCH : Number(values.batch);
  if (!Number.isInteger(batch) || batch < 1 || batch > MAX_BATCH) {
    throw new UserError(`--batch must be a whole number from 1 to ${MAX_BATCH}, not "${values.batch}".`);
  }
  const timeoutSeconds = values.timeout === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(values.timeout);
  if (!(timeoutSeconds > 0 && timeoutSeconds <= 600)) {
    throw new UserError(`--timeout must be a number of seconds above 0 and at most 600, not "${values.timeout}".`);
  }
  const today = values.today === undefined ? todayUtc(now()) : values.today.trim();
  if (!isIsoDate(today)) throw new UserError(`--today must be a date written YYYY-MM-DD, not "${values.today}".`);
  return {
    input: positionals[0],
    threshold,
    dateFrom: parseDateFrom(values["date-from"]),
    today,
    batch,
    timeoutSeconds,
    json: values.json,
    dryRun: values["dry-run"],
  };
}

const describeDateFrom = (dateFrom) => (dateFrom.mode === "fixed" ? dateFrom.date : dateFrom.mode);

/** Runs the tool. Returns the exit code: 0 nothing to review, 1 claims to review or steering text, 2 an error. */
export async function main(argv, io = {}) {
  const {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    fetchImpl = globalThis.fetch,
    now = () => new Date(),
    gitRunner,
  } = io;
  const write = (stream, text) => stream.write(text.endsWith("\n") ? text : `${text}\n`);
  try {
    const options = parseOptions(argv, now);
    if (options.help || options.version) {
      write(stdout, options.help ? USAGE : VERSION);
      return 0;
    }

    const loaded = loadInput(options.input, { dateFrom: options.dateFrom, gitRunner });
    for (const note of loaded.notes) write(stderr, `stale-claims: ${note}`);
    const model = env.TYPESAFE_MODEL?.trim() || DEFAULT_MODEL;
    const meta = {
      version: VERSION,
      today: options.today,
      batch: options.batch,
      dateFrom: describeDateFrom(options.dateFrom),
      model,
      files: loaded.files,
      skipped: loaded.skipped,
      notes: loaded.notes,
      documents: loaded.documents,
    };
    const plan = planRequests(loaded.documents, { batch: options.batch, model, today: options.today });

    if (options.dryRun) {
      write(stdout, options.json ? JSON.stringify(dryRunJson(plan, meta), null, 2) : formatDryRun(plan, meta));
      return 0;
    }

    const apiKey = env.TYPESAFE_API_KEY?.trim();
    if (!apiKey && plan.requests.length) {
      throw new UserError(
        "TYPESAFE_API_KEY is not set. Get a key at https://typesafe.ai and export it first, or use --dry-run to see what would be sent.",
      );
    }
    const progress = stderr.isTTY
      ? (done, total) => stderr.write(`\rchecked ${done} of ${total} requests${done === total ? "\n" : ""}`)
      : undefined;
    const result = await runPlan(plan, {
      threshold: options.threshold,
      apiKey,
      model,
      timeoutSeconds: options.timeoutSeconds,
      fetchImpl,
      onProgress: progress,
    });
    write(stdout, options.json ? JSON.stringify(toJson(result, meta), null, 2) : formatReport(result, meta));
    return result.summary.review > 0 || result.summary.steering > 0 ? 1 : 0;
  } catch (error) {
    const known = error instanceof UserError || error instanceof JevError;
    write(stderr, `stale-claims: ${known ? error.message : `unexpected error: ${error?.message ?? error}`}`);
    return 2;
  }
}
