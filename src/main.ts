import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { ceiling, int, key } from "./weft/index-cells.js";
import { assets, read, json } from "./custodians/load.js";
import { assessRecovery } from "./custodians/recovery.js";
import { survey } from "./custodians/catalogue.js";
import { inspectRun, runs } from "./review/permit.js";
import { batchReport, rowView, compareRuns, workshopRuns } from "./review/statistics.js";
import { crossChecks, handoffs, locateRow } from "./review/threads.js";
import { certify, prove, verify } from "./dispatch/proofs.js";
import { bundle, lostParts, receive } from "./dispatch/bundle.js";
import { planDispatch } from "./dispatch/desk.js";
import { inspectSection, delta, saveOtherLayout } from "./weft/revisions.js";
import { priorCandidates, knownSources } from "./custodians/trace.js";

const HELP = [
  "review RUN FILE...",
  "survey LIMIT FILE...",
  "overview LIMIT FILE...",
  "rows RUN FIRST END LIMIT FILE...",
  "workshop CODE LIMIT FILE...",
  "materials BATCH LIMIT FILE...",
  "locate RUN ROW FILE...",
  "cross RUN FIRST END LIMIT FILE...",
  "handoffs RECIPIENT LIMIT FILE...",
  "history RUN LIMIT FILE...",
  "sources RUN LIMIT FILE...",
  "compare RUN LIMIT OLD... -- NEW...",
  "section N FILE",
  "delta LIMIT OLD NEW",
  "convert VERSION SOURCE DESTINATION",
  "save RUN RECEIPT FILE...",
  "verify RECEIPT FILE...",
  "prove RECEIPT N ORIGINAL",
  "lost RECEIPT LIMIT FILE...",
  "bundle RECEIPT BYTES FILE...",
  "dispatch LIST BYTES FILE...",
  "recovery CANDIDATE LIMIT FILE...",
  "receive TRANSFER",
].join("\n");

function number(value: string, high: number, low = 1) {
  if (!/^(0|[1-9][0-9]{0,9})$/.test(value)) {
    throw new RangeError("expected integer argument");
  }
  return int(Number(value), low, high, "argument");
}

export async function command(args: string[]) {
  const [action, ...fields] = args;
  if (!action || action === "--help") {
    return HELP;
  }
  if (action === "section") {
    return inspectSection(await read(fields[1], ceiling.tape), number(fields[0], ceiling.rows));
  }
  if (action === "delta") {
    const a = await read(fields[1], ceiling.tape);
    const b = await read(fields[2], ceiling.tape);
    return delta(a, b, number(fields[0], 200));
  }
  if (action === "convert") {
    const outcome = saveOtherLayout(await read(fields[1], ceiling.tape), number(fields[0], 2) as 1 | 2);
    if (!outcome.converted) {
      return outcome;
    }
    const { bytes, ...summary } = outcome;
    await writeFile(fields[2], bytes, { flag: "wx" });
    return { ...summary, amount: bytes.length };
  }
  if (action === "receive") {
    return receive(await json(fields[0], true));
  }
  if (action === "prove") {
    return prove(await json(fields[0]), number(fields[1], 9600), await read(fields[2], ceiling.tape));
  }
  if (action === "dispatch") {
    const { input, raw } = await assets(fields.slice(2));
    return planDispatch(input, raw, await json(fields[0]), number(fields[1], ceiling.input));
  }
  if (action === "recovery") {
    const { raw } = await assets(fields.slice(2));
    const candidate = await read(fields[0], ceiling.tape);
    return assessRecovery(raw, candidate, number(fields[1], 200));
  }
  if (action === "bundle" || action === "verify" || action === "lost") {
    const stored = await json(fields[0]);
    const inside = await assets(fields.slice(action === "verify" ? 1 : 2));
    if (action === "verify") {
      return verify(inside.input, stored);
    }
    if (action === "lost") {
      return lostParts(inside.input, stored, number(fields[1], 200));
    }
    const result = bundle(inside.input, inside.raw, stored, number(fields[1], ceiling.input));
    return !result.ready ? result : { receipt: result.receipt, bytes: result.bytes,
      parts: result.parts.map(item => ({ spool: item.spool, payload: item.bytes.toString("base64") })) };
  }
  if (action === "overview" || action === "survey") {
    const input = (await assets(fields.slice(1))).input;
    const max = number(fields[0], 200);
    return action === "overview" ? runs(input, max) : survey(input, max);
  }
  const focus = key(fields[0]);
  if (action === "compare") {
    const point = fields.indexOf("--", 2);
    if (point <= 2 || point === fields.length - 1 || fields.indexOf("--", point + 1) >= 0) {
      throw new RangeError("separate prior and current inputs using --");
    }
    const old = (await assets(fields.slice(2, point))).input;
    return compareRuns(old, (await assets(fields.slice(point + 1))).input, focus, number(fields[1], 200));
  }
  if (action === "rows" || action === "cross") {
    const input = (await assets(fields.slice(4))).input;
    const start = number(fields[1], 399, 0), end = number(fields[2], 400, 1), limit = number(fields[3], 200);
    return action === "rows" ? rowView(input, focus, start, end, limit) : crossChecks(input, focus, start, end, limit);
  }
  if (action === "locate") {
    return locateRow((await assets(fields.slice(2))).input, focus, number(fields[1], 399, 0));
  }
  if (["workshop", "materials", "handoffs", "history", "sources"].includes(action)) {
    const input = (await assets(fields.slice(2))).input;
    const max = number(fields[1], 200);
    switch (action) {
      case "workshop": return workshopRuns(input, focus, max);
      case "materials": return batchReport(input, focus, max);
      case "handoffs": return handoffs(input, focus, max);
      case "history": return priorCandidates(input, focus, max);
      default: return knownSources(input, focus, max);
    }
  }
  if (action === "review" || action === "save") {
    const { input } = await assets(fields.slice(action === "review" ? 1 : 2));
    if (action === "review") {
      return inspectRun(input, focus);
    }
    const saved = certify(input, focus);
    if (!saved) {
      return { saved: false, report: inspectRun(input, focus).issues };
    }
    await writeFile(fields[1], JSON.stringify(saved) + "\n", { flag: "wx" });
    return { saved: true, certificate: saved };
  }
  throw new RangeError(HELP);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const result = await command(process.argv.slice(2));
    process.stdout.write((typeof result === "string" ? result : JSON.stringify(result, null, 2)) + "\n");
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  }
}
