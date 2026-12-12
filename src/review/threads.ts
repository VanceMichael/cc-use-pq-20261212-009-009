import { locatedRecords, records, unique, type Records } from "../custodians/catalogue.js";
import type { Evidence } from "../weft/spool.js";
import { int, key } from "../weft/index-cells.js";
import { inspectRun } from "./permit.js";
import { readingTable } from "./plot.js";

export function locateRow(collection: Records, id: string, row: number) {
  key(id);
  int(row, 0, 399, "target row");
  const sample = inspectRun(collection, id);
  if (sample.state === "unknown") {
    return { known: false as const, run: id, errors: sample.issues };
  }
  const portions = locatedRecords(collection, id, "tile").filter(x => x.data.y <= row && x.data.y + x.data.rows > row);
  const related = portions.map(({ data, origins, disputed }) => {
    const start = (row - data.y) * data.width;
    return { stage: data.stage, width: data.width, shape: [data.y, data.y + data.rows], disputed,
      indexes: data.indices.slice(start, start + data.width), origins };
  });
  const endorsements = locatedRecords(collection, id, "inspection").filter(x => x.data.row === row);
  return { known: true as const, run: id, row, portions: related,
    readings: readingTable(collection, id, row),
    cellChecks: sample.workshop.examined.filter(x => x.point.y === row),
    missing: sample.evaluation.skipped.find(x => x.row === row) ?? null,
    unassociated: endorsements.filter(x => !sample.workshop.examined.some(y => y.point.x === x.data.line && y.point.y === row))
      .map(item => ({ col: item.data.line, witness: item.data.witness, condition: item.data.condition,
        disputed: item.disputed, sources: item.origins })) };
}

export function crossChecks(collection: Records, id: string, lower: number, higher: number, maximum: number) {
  key(id);
  int(lower, 0, 399, "beginning row");
  int(higher, lower + 1, 400, "ending row");
  int(maximum, 1, 200, "crosscheck report size");
  const sample = inspectRun(collection, id);
  if (sample.state === "unknown") {
    return { available: false as const, run: id, errors: sample.issues };
  }
  type Group = { first: number; last: number; rows: number; amount: number; evidence: Evidence[] };
  const statuses = new Map<string, Group>();
  const joint = new Map<number, Array<typeof sample.workshop.examined[number]>>();
  for (const check of sample.workshop.examined) {
    if (check.point.y >= lower && check.point.y < higher) {
      const seen = joint.get(check.point.y) ?? [];
      seen.push(check);
      joint.set(check.point.y, seen);
    }
  }
  for (const [row, accidents] of Array.from(joint).sort(([a], [b]) => a - b)) {
    for (const name of new Set(accidents.map(x => x.condition))) {
      const group = statuses.get(name) ?? { first: row, last: row, rows: 0, amount: 0, evidence: [] };
      const matching = accidents.filter(x => x.condition === name);
      group.first = Math.min(row, group.first);
      group.last = Math.max(row, group.last);
      group.rows++;
      group.amount += matching.length;
      group.evidence.push(...matching.flatMap(x => x.sources));
      statuses.set(name, group);
    }
  }
  const work = Array.from(statuses).sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([condition, data]) => ({ condition, ...data, evidence: unique(data.evidence) }));
  const excluded = sample.evaluation.skipped.filter(row => row.row >= lower && row.row < higher);
  return { available: true as const, run: id, lower, higher, state: sample.state, excluded: excluded.slice(0, maximum),
    totalExcluded: excluded.length, categories: work, totalCompared: sample.evaluation.compared.filter(row => row >= lower && row < higher).length };
}

export function handoffs(collection: Records, recipient: string, cap: number) {
  key(recipient);
  int(cap, 1, 200, "handoff query cap");
  const reports = [];
  const totals = { clear: 0, pending: 0, unknown: 0 };
  for (const id of Array.from(collection.items.keys()).sort()) {
    const transfers = records(collection, id, "delivery").filter(x => x.data.receivedBy === recipient);
    if (!transfers.length) {
      continue;
    }
    const review = inspectRun(collection, id);
    const state = review.state === "ready" ? "clear" : review.state;
    totals[state]++;
    if (reports.length < cap) {
      reports.push({ run: id, recipient, state, catalogue: transfers[0].data.catalogue,
        sources: unique(transfers.flatMap(x => x.origins)), issues: review.issues });
    }
  }
  const count = Object.values(totals).reduce((a, b) => a + b, 0);
  return { recipient, count, reports, totals, omitted: count - reports.length };
}
