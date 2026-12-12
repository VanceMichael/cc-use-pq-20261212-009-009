import { disputeList, locatedRecords, records, unique, type Records } from "../custodians/catalogue.js";
import { int, key } from "../weft/index-cells.js";
import { patternPlot } from "./plot.js";
import { materialReview, acceptanceProof } from "./expertise.js";

export function inspectRun(input: Records, run: string) {
  key(run);
  const conflicts = disputeList(input, run);
  const templates = locatedRecords(input, run, "pattern");
  const textiles = locatedRecords(input, run, "palette");
  const template = templates[0];
  const textile = textiles[0];
  if (!template || !textile) {
    return { state: "unknown" as const, run,
      issues: [...(!template ? ["pattern unavailable"] : []), ...(!textile ? ["palette unavailable"] : [])], conflicts };
  }
  // Two independent declarations of the authorized pattern or the material
  // itself cannot be reconciled by picking an arrival: without a single
  // applicable original the run's basis is genuinely unknown.  The conflict
  // keeps its cause and every physical source for the examiner.
  const doubled: string[] = [];
  if (templates.length > 1) {
    doubled.push("competing pattern declarations");
    conflicts.push({ id: run + "/pattern", reason: "competing pattern declarations", kinds: ["pattern"],
      origins: unique(templates.flatMap(item => item.origins)) });
  }
  if (textiles.length > 1) {
    doubled.push("competing palette declarations");
    conflicts.push({ id: run + "/palette", reason: "competing palette declarations", kinds: ["palette"],
      origins: unique(textiles.flatMap(item => item.origins)) });
  }
  if (doubled.length) {
    return { state: "unknown" as const, run, issues: doubled, conflicts };
  }
  const pattern = template.data, palette = textile.data;
  const issues: string[] = [];
  if (palette.colors.length !== pattern.colors.length || palette.colors.some(color => !pattern.colors.includes(color))) {
    issues.push("sample colors differ from authorized pattern");
  }
  const evaluation = patternPlot(input, pattern, palette);
  const workshop = materialReview(input, pattern, palette, evaluation.mismatches);
  const handoff = acceptanceProof(input, pattern, palette);
  if (evaluation.skipped.length || evaluation.issues.length) {
    issues.push("unverified coordinates in the sample");
  }
  if (evaluation.mismatches.length > pattern.maxMismatch) {
    issues.push("total mismatch exceeds pattern tolerance");
  }
  if (workshop.unresolved.length) {
    issues.push("mismatch requires an independent resolution");
  }
  if (conflicts.length) {
    issues.push("competing physical records");
  }
  if (!handoff.valid) {
    issues.push(handoff.reason);
  }
  return { state: issues.length ? "pending" as const : "ready" as const,
    run, template: template.data.pattern, producer: palette.workshop, batch: palette.batch,
    issues, conflicts, evidence: unique([...template.origins, ...textile.origins, ...evaluation.evidence, ...workshop.evidence, ...handoff.sources]),
    evaluation, workshop, handoff };
}

export function runs(input: Records, max: number) {
  int(max, 1, 200, "summary limit");
  const labels = Array.from(new Set([...input.items.keys(), ...Array.from(input.disputed.keys()).map(key => key.split("/")[0])])).sort();
  const totals = { unknown: 0, pending: 0, ready: 0 };
  const items = [];
  for (const label of labels) {
    const view = inspectRun(input, label);
    totals[view.state]++;
    if (items.length < max) {
      items.push({ run: label, state: view.state, issues: view.issues });
    }
  }
  return { total: labels.length, omitted: labels.length - items.length, totals, items };
}
