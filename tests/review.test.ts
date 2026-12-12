import assert from "node:assert/strict";
import { test } from "node:test";
import { copySet, sample } from "../examples/sample.js";
import { catalogue, disputeList, records, survey } from "../src/custodians/catalogue.js";
import { assessRecovery } from "../src/custodians/recovery.js";
import { knownSources, priorCandidates } from "../src/custodians/trace.js";
import { inspectRun, runs } from "../src/review/permit.js";
import { rowView, compareRuns, workshopRuns, batchReport } from "../src/review/statistics.js";
import { locateRow, crossChecks, handoffs } from "../src/review/threads.js";
import { spool } from "../src/weft/spool.js";
import type { Palette, Tile } from "../src/weft/contracts.js";

function full(options?: Parameters<typeof copySet>[1]) {
  return catalogue(copySet("SILK-1", options));
}

test("colors are judged by palette identity after remapping, with one valid independent adjustment", () => {
  const report = inspectRun(full(), "SILK-1");
  assert.equal(report.state, "ready");
  assert.deepEqual(report.evaluation.compared, [0, 1]);
  assert.equal(report.evaluation.total, 6);
  assert.deepEqual(report.evaluation.mismatches, [{ y: 1, x: 1, expected: "RED", actual: "BLUE" }]);
  assert.equal(report.workshop.examined[0].condition, "accepted");
  assert.equal(report.workshop.unresolved.length, 0);
  assert.deepEqual(report.evidence.map(item => item.spool), [1, 1, 2, 2, 2, 3]);
});

test("workshop's own accreditation cannot waive its manufacturing difference", () => {
  const report = inspectRun(full({ reviewer: "NORTH" }), "SILK-1");
  assert.equal(report.state, "pending");
  assert.equal(report.workshop.examined[0].condition, "not-independent");
  assert.equal(report.workshop.unresolved[0].witness, "EXAMINER");
  assert.ok(report.issues.includes("mismatch requires an independent resolution"));
});

test("an independent repair decision and a never-present adjudication are traceable separately", () => {
  const repair = locateRow(full({ condition: "repair" }), "SILK-1", 1);
  const absent = locateRow(full({ missing: true }), "SILK-1", 1);
  assert.equal(repair.known, true);
  assert.equal(absent.known, true);
  if (!repair.known || !absent.known) throw new Error("row not known");
  assert.equal(repair.cellChecks[0].condition, "repair");
  assert.equal(repair.cellChecks[0].sources[0].spool, 2);
  assert.equal(absent.cellChecks[0].condition, "missing");
  assert.deepEqual(absent.cellChecks[0].sources, []);
});

test("an examiner cannot waive the run-wide tolerance", () => {
  const report = inspectRun(full({ limit: 0 }), "SILK-1");
  assert.equal(report.state, "pending");
  assert.deepEqual(report.issues, ["total mismatch exceeds pattern tolerance"]);
});

test("independent approvals refer to actual differing material and do not approve unrelated rows", () => {
  const f = sample();
  const all = catalogue([
    ...copySet(),
    spool(4, 1, [{ type: "inspection", run: "SILK-1", line: 0, row: 0, workshop: "SOUTH",
      condition: "accepted", witness: "VISITOR" }]),
  ]);
  assert.equal(f.workshop.length, 3);
  const row = locateRow(all, "SILK-1", 0);
  assert.equal(row.known, true);
  if (!row.known) throw new Error("row not known");
  assert.deepEqual(row.cellChecks, []);
  assert.equal(row.unassociated[0].witness, "VISITOR");
  assert.equal(row.unassociated[0].sources[0].spool, 4);
});

test("overlapping pieces are flagged while independent rows can still be compared", () => {
  const tile = sample().pattern[1] as Tile;
  const overlapping = spool(4, 2, [{ ...tile, y: 1, rows: 1, indices: [1, 0, 1] }]);
  const archive = catalogue([...copySet(), overlapping]);
  const rows = rowView(archive, "SILK-1", 0, 2, 6);
  assert.equal(rows.recognized, true);
  if (!rows.recognized) throw new Error("row absent");
  assert.equal(rows.state, "pending");
  assert.deepEqual(rows.compared, [0]);
  assert.deepEqual(rows.skipped, [{ row: 1, master: "overlap", swatch: "accepted" }]);
  const physical = locateRow(archive, "SILK-1", 1);
  if (!physical.known) throw new Error("row absent from physical trace");
  assert.deepEqual(physical.portions.map(x => x.origins[0].spool).sort(), [1, 2, 4]);
});

test("conflicting palette declarations preserve citations instead of selecting an arrival", () => {
  const palette = sample().workshop[0] as Palette;
  const competing = spool(4, 1, [{ ...palette, workshop: "EAST" }]);
  const originals = copySet();
  const archive = catalogue([competing, ...originals.reverse()]);
  assert.deepEqual(records(archive, "SILK-1", "palette"), []);
  const conflicts = disputeList(archive, "SILK-1");
  assert.deepEqual(conflicts.map(x => x.id), ["SILK-1/palette"]);
  assert.deepEqual(conflicts[0].origins.map(x => x.spool), [2, 4]);
  assert.equal(inspectRun(archive, "SILK-1").state, "unknown");
  assert.equal(priorCandidates(archive, "SILK-1", 20).contested, 1);
  assert.deepEqual(knownSources(archive, "SILK-1", 2).sources.map(x => x.conflicting), [0, 1, 0, 1]);
});

test("physical duplicate copies and same-number disagreement are reported separately", () => {
  const originals = copySet();
  const incompatible = copySet("SILK-1", { missing: true })[1];
  const agreed = catalogue([...originals, originals[0]]);
  const disagreed = catalogue([...originals, incompatible, originals[0]]);
  assert.equal(survey(agreed, 8).dupeFiles, 1);
  assert.equal(survey(disagreed, 8).count, 2);
  assert.equal(survey(disagreed, 8).total, 2);
  assert.ok(disagreed.rejected.every(row => row.spool === 2));
  assert.equal(inspectRun(disagreed, "SILK-1").state, "unknown");
});

test("comparison summaries reflect changes in endorsement and fail on unsupported windows", () => {
  const before = full({ condition: "repair" });
  const after = full();
  const changed = compareRuns(before, after, "SILK-1", 1);
  assert.equal(changed.checkFrom, "pending");
  assert.equal(changed.checkTo, "ready");
  assert.deepEqual(changed.totals, { unchanged: 0, gone: 0, new: 0, changed: 1 });
  const summary = crossChecks(after, "SILK-1", 0, 2, 1);
  assert.equal(summary.available, true);
  if (!summary.available) throw new Error("missing crosscheck");
  assert.deepEqual(summary.categories.map(x => [x.condition, x.rows, x.amount]), [["accepted", 1, 1]]);
  assert.throws(() => crossChecks(after, "SILK-1", 1, 1, 1), /ending row/);
});

test("company views keep rejected repairs and custody outcomes out of cleared totals", () => {
  const a = sample("SILK-1");
  const b = sample("SILK-2", { missing: true });
  const archive = catalogue([spool(1, 1, [...a.pattern, ...b.pattern]), spool(2, 2, [...a.workshop, ...b.workshop]),
    spool(3, 1, [...a.transfer, ...b.transfer])]);
  const summary = runs(archive, 1);
  assert.equal(summary.omitted, 1);
  assert.deepEqual(summary.totals, { unknown: 0, pending: 1, ready: 1 });
  assert.deepEqual(handoffs(archive, "ARCHIVE", 1).totals, { clear: 1, pending: 1, unknown: 0 });
  assert.equal(workshopRuns(archive, "NORTH", 1).totals.unresolved, 1);
  const view = batchReport(archive, "NATURAL-9", 1);
  assert.equal(view.workshops, 1);
  assert.equal(view.total, 2);
  assert.equal(view.omitted, 1);
  assert.equal(view.causes[0].evidence[0].spool, 2);
});

test("a restored section can mend review without changing the source report for unrelated material", () => {
  const originals = copySet();
  const cut = [originals[0], originals[1].subarray(0, -5), originals[2]];
  const summary = assessRecovery(cut, originals[1], 1);
  assert.equal(summary.accepted, true);
  if (!("changes" in summary)) throw new Error("could not compare recovery");
  assert.deepEqual(summary.recovered, [3]);
  assert.equal(summary.changes[0].handoffSources[0].spool, 3);
  assert.equal(summary.changes[0].after, "ready");
  const untouched = assessRecovery(originals, originals[1], 1);
  assert.deepEqual(untouched, { accepted: false, reason: "stored spool has no missing sections", spool: 2 });
});

test("replacement cannot rewrite an independently readable material declaration", () => {
  const originals = copySet();
  const cut = [originals[0], originals[1].subarray(0, -7), originals[2]];
  const changed = sample();
  changed.workshop[0] = { ...changed.workshop[0] as Palette, batch: "NEW-BATCH" };
  const report = assessRecovery(cut, spool(2, 2, changed.workshop), 1);
  assert.equal(report.accepted, false);
  assert.equal("intact" in report ? report.intact.state : null, "different");
  assert.equal(assessRecovery(cut, spool(6, 2, changed.workshop), 1).accepted, false);
});

test("independently valid replacements can still introduce a second competing endorsement", () => {
  const complete = copySet();
  const newReport = sample("SILK-1", { condition: "repair" }).workshop.at(-1)!;
  const competing = spool(10, 1, [newReport]);
  const archived = [complete[0], complete[1].subarray(0, -6), complete[2], competing];
  const result = assessRecovery(archived, complete[1], 2);
  assert.equal(result.accepted, false);
  if (!("changes" in result)) throw new Error("recovery comparison missing");
  assert.equal(result.changes[0].introducedDisputes[0].id, "SILK-1/inspection/1/1");
});
