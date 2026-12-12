import assert from "node:assert/strict";
import { test } from "node:test";
import { sample, copySet } from "../examples/sample.js";
import { catalogue, disputeList, records, survey } from "../src/custodians/catalogue.js";
import { inspectRun } from "../src/review/permit.js";
import { locateRow, crossChecks } from "../src/review/threads.js";
import { rowView } from "../src/review/statistics.js";
import { certify, verify } from "../src/dispatch/proofs.js";
import { planDispatch } from "../src/dispatch/desk.js";
import { decodeSpool, sha, spool } from "../src/weft/spool.js";
import { identity, type Tile } from "../src/weft/contracts.js";
import { patternPlot, readingTable } from "../src/review/plot.js";

function perms<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  return items.flatMap((item, index) =>
    perms(items.filter((_, other) => other !== index)).map(rest => [item, ...rest]));
}

// Rewrite the directory rows in a new order while keeping every row verbatim.
function reorderDirectory(raw: Buffer, order: number[]) {
  const bytes = Buffer.from(raw);
  const size = bytes.readUInt32BE(12);
  const first = bytes.readUInt32BE(16);
  const rows = Array.from({ length: size }, (_, index) => Buffer.from(bytes.subarray(56 + index * 22, 56 + (index + 1) * 22)));
  order.forEach((source, target) => rows[source].copy(bytes, 56 + target * 22));
  Buffer.from(sha(bytes.subarray(56, first)), "hex").copy(bytes, 24);
  return bytes;
}

test("directory row order never changes which independent sections are readable", () => {
  const raw = spool(31, 2, sample().workshop);
  const plain = decodeSpool(raw);
  assert.deepEqual(plain.items.map(row => row.origin.section), [1, 2, 3]);
  for (const order of perms([0, 1, 2])) {
    const decoded = decodeSpool(reorderDirectory(raw, order));
    assert.deepEqual(decoded.items.map(row => row.data), plain.items.map(row => row.data));
    assert.deepEqual(decoded.items.map(row => row.origin.section), [1, 2, 3]);
    assert.deepEqual(decoded.failures, []);
  }
});

test("a section that duplicates another's ground is resolved by offset, not row position", () => {
  const raw = spool(32, 1, sample().workshop);
  const first = raw.readUInt32BE(16);
  const bytes = Buffer.from(raw);
  const source = Buffer.from(bytes.subarray(56, 78));
  const second = 56 + 22;
  bytes.writeUInt32BE(2, second);
  bytes[second + 4] = source[4];
  bytes.writeUInt32BE(source.readUInt32BE(6), second + 6);
  bytes.writeUInt32BE(source.readUInt32BE(10), second + 10);
  source.copy(bytes, second + 14, 14, 22);
  Buffer.from(sha(bytes.subarray(56, first)), "hex").copy(bytes, 24);
  const decoded = decodeSpool(bytes);
  assert.equal(decoded.items.some(row => row.origin.section === 2), false);
  assert.equal(decoded.failures.length, 1);
  assert.match(decoded.failures[0].reason, /overlaps/);
});

test("partial retransmissions leave the intact original independent and reviewable", () => {
  const originals = copySet();
  const archive = catalogue([originals[0], originals[1], originals[1].subarray(0, -1), originals[2]]);
  assert.equal(archive.spools.has(2), true);
  assert.equal(archive.rejected.length, 1);
  assert.equal(archive.copies.get(2), 1);
  assert.equal(inspectRun(archive, "SILK-1").state, "ready");
  const seal = certify(archive, "SILK-1");
  assert.ok(seal);
  assert.deepEqual(verify(archive, seal), { ok: true });
});

test("a damaged copy cannot outvote a readable independent original across every arrival order", () => {
  const originals = copySet();
  const inputs = [originals[0], originals[1], originals[1].subarray(0, -3), originals[2]];
  const target = catalogue(inputs);
  const state = inspectRun(target, "SILK-1").state;
  const seal = certify(target, "SILK-1")?.checksum;
  const evidence = target.spools.get(2)!.fingerprint;
  for (const order of perms(inputs)) {
    const archive = catalogue(order);
    assert.equal(inspectRun(archive, "SILK-1").state, state);
    assert.equal(certify(archive, "SILK-1")?.checksum, seal);
    assert.equal(archive.spools.get(2)?.fingerprint, evidence);
    assert.equal(archive.rejected.length, 1);
  }
});

test("overlapping master segments with different ground keep both citations and a stated cause", () => {
  const pattern = sample().pattern;
  const tile = pattern[1] as Tile;
  const narrow = { ...tile, y: 1, rows: 1, width: 3, indices: [1, 0, 1] };
  const archive = catalogue([...copySet(), spool(40, 1, [narrow])]);
  const report = inspectRun(archive, "SILK-1");
  const row = rowView(archive, "SILK-1", 1, 2, 5);
  if (!row.recognized) throw new Error("row not recognized");
  assert.deepEqual(row.skipped.map(item => [item.row, item.master]), [[1, "overlap"]]);
  const located = locateRow(archive, "SILK-1", 1);
  if (!located.known) throw new Error("row not located");
  // The row carries the full two-row reading, the shortened one-row reading and
  // the swatch; each physical source stays visible to the examiner.
  const sources = new Set(located.portions.flatMap(item => item.origins.map(origin => origin.spool)));
  assert.deepEqual([...sources].sort((a, b) => a - b), [1, 2, 40]);
  const table = readingTable(archive, "SILK-1", 1);
  assert.deepEqual(table.filter(item => item.stage === "master").map(item => item.identity),
    ["SILK-1/tile/master/0", "SILK-1/tile/master/1"]);
  assert.equal(located.readings.filter(item => item.stage === "master").every(item => !item.adopted), true);
  assert.deepEqual(report.conflicts, []);
});

test("a coordinate with opposing independent adjudications stays open and cites both", () => {
  const base = copySet();
  const accept = { type: "inspection" as const, run: "SILK-1", line: 1, row: 1, workshop: "SOUTH", witness: "A", condition: "accepted" as const };
  const reject = { type: "inspection" as const, run: "SILK-1", line: 1, row: 1, workshop: "EAST", witness: "B", condition: "repair" as const };
  const archive = catalogue([...base, spool(45, 1, [accept]), spool(46, 2, [reject])]);
  const report = inspectRun(archive, "SILK-1");
  assert.equal(report.state, "pending");
  const reviewed = report.workshop.examined[0];
  assert.equal(reviewed.condition, "conflicting");
  assert.deepEqual(reviewed.sources.map(item => item.spool), [2, 45, 46]);
  assert.equal(reviewed.considered.length, 3);
  const cross = crossChecks(archive, "SILK-1", 0, 2, 10);
  if (!cross.available) throw new Error("crosscheck missing");
  assert.deepEqual(cross.categories.map(item => item.condition), ["conflicting"]);
  assert.deepEqual(cross.categories[0].evidence.map(item => item.spool), [2, 45, 46]);
});

test("a second authorized pattern is an explicit conflict rather than a silently preferred row", () => {
  const original = sample().pattern[0];
  if (original.type !== "pattern") throw new Error("sample lacks an authorized pattern");
  const rival = { ...original, pattern: "DELTA" };
  const archive = catalogue([...copySet(), spool(47, 1, [rival])]);
  const report = inspectRun(archive, "SILK-1");
  assert.equal(report.state, "unknown");
  assert.ok(report.issues.includes("competing pattern declarations"));
  const conflicts = disputeList(archive, "SILK-1");
  assert.deepEqual(conflicts.map(item => item.id), ["SILK-1/pattern"]);
  assert.ok(conflicts[0].origins.length >= 2);
  assert.equal(records(archive, "SILK-1", "pattern").length, 0);
});

test("permuting the whole arrival set leaves range, comparison totals and the seal unchanged", () => {
  const f = sample();
  const tile = f.pattern[1] as Tile;
  const extra = [
    spool(50, 1, [{ type: "inspection", run: "SILK-1", line: 0, row: 0, workshop: "EAST",
      witness: "VISITOR", condition: "accepted" }]),
    spool(51, 2, [{ ...tile, y: 1, rows: 1, width: 3, indices: [1, 0, 1] }]),
  ];
  const base = [...copySet(), ...extra];
  let expected: string | null = null;
  for (const order of perms(base)) {
    const archive = catalogue(order);
    const review = inspectRun(archive, "SILK-1");
    if (review.state === "unknown" || !review.evaluation || !review.workshop) throw new Error("run not reviewable");
    const cross = crossChecks(archive, "SILK-1", 0, 2, 10);
    assert.equal(cross.available, true);
    if (!cross.available) throw new Error("crosscheck missing");
    const shape = JSON.stringify({ state: review.state, compared: review.evaluation.compared,
      total: review.evaluation.total, skipped: review.evaluation.skipped,
      examined: review.workshop.examined.map(item => [item.point.y, item.point.x, item.condition]),
      categories: cross.categories.map(item => [item.condition, item.rows, item.amount]),
      totalCompared: cross.totalCompared, seal: certify(archive, "SILK-1")?.checksum });
    expected ??= shape;
    assert.equal(shape, expected);
  }
});

test("dispatch allocation is independent of request order across receivers and capacity", () => {
  const a = sample("SILK-1");
  const b = sample("SILK-2", { receiver: "LIBRARY" });
  const raw = [
    spool(1, 1, [...a.pattern, ...b.pattern]),
    spool(2, 2, [...a.workshop, ...b.workshop]),
    spool(3, 1, [...a.transfer, ...b.transfer]),
  ];
  const archive = catalogue(raw);
  const size = raw.reduce((sum, part) => sum + part.length, 0);
  const requests = [
    { run: "SILK-1", receiver: "ARCHIVE", maxBytes: size },
    { run: "SILK-2", receiver: "LIBRARY", maxBytes: size },
  ];
  for (const capacity of [size, size * 2]) {
    const shapes = perms(requests).map(order => {
      const plan = planDispatch(archive, raw, order, capacity);
      const entries = plan.entries.map(entry => [entry.run, entry.state, entry.state === "reserved" ? entry.bytes : null])
        .sort((left, right) => String(left[0]).localeCompare(String(right[0]), "en"));
      return JSON.stringify({ allocated: plan.allocated, available: plan.available, entries, groups: plan.groups });
    });
    assert.equal(new Set(shapes).size, 1);
  }
});
