import { locatedRecords, records, type Records, unique } from "../custodians/catalogue.js";
import { int, key } from "../weft/index-cells.js";
import { inspectRun } from "./permit.js";

export function rowView(input: Records, run: string, from: number, to: number, limit: number) {
  key(run);
  int(from, 0, 399, "first row");
  int(to, from + 1, 400, "final row");
  int(limit, 1, 200, "row report limit");
  const check = inspectRun(input, run);
  if (check.state === "unknown") {
    return { recognized: false as const, run, issues: check.issues };
  }
  const compared = check.evaluation.compared.filter(row => row >= from && row < to);
  const skipped = check.evaluation.skipped.filter(row => row.row >= from && row.row < to);
  const status = new Map<number, { repairs: number; waived: number; unresolved: number; contested: number }>();
  for (const evidence of check.workshop.examined) {
    const row = evidence.point.y;
    if (row < from || row >= to) {
      continue;
    }
    const value = status.get(row) ?? { repairs: 0, waived: 0, unresolved: 0, contested: 0 };
    value.repairs++;
    if (evidence.condition === "accepted") {
      value.waived++;
    } else {
      value.unresolved++;
    }
    value.contested += Number(evidence.condition === "conflicting");
    status.set(row, value);
  }
  const rows = Array.from(status.entries()).sort(([a], [b]) => a - b);
  const unresolved = check.evaluation.unresolved.filter(item => item.row >= from && item.row < to);
  return { recognized: true as const, run, from, to, compared, skipped, unresolved, state: check.state,
    affectedRows: rows.length, omitted: Math.max(0, rows.length - limit),
    rows: rows.slice(0, limit).map(([row, counts]) => ({ row, ...counts })) };
}

export function compareRuns(before: Records, after: Records, run: string, max: number) {
  const earlier = inspectRun(before, run);
  const later = inspectRun(after, run);
  int(max, 1, 200, "change limit");
  const a = earlier.state === "unknown" ? [] : earlier.workshop.examined;
  const b = later.state === "unknown" ? [] : later.workshop.examined;
  const old = new Map(a.map(x => [x.point.y + "/" + x.point.x, x]));
  const now = new Map(b.map(x => [x.point.y + "/" + x.point.x, x]));
  const coords = Array.from(new Set([...old.keys(), ...now.keys()])).sort((x, y) => {
    const [rowA, a] = x.split("/").map(Number);
    const [rowB, b] = y.split("/").map(Number);
    return rowA - rowB || a - b;
  });
  const totals = { unchanged: 0, gone: 0, new: 0, changed: 0 };
  const rows = [];
  for (const position of coords) {
    const older = old.get(position);
    const newer = now.get(position);
    const mark = !older ? "new" : !newer ? "gone" : JSON.stringify(older) === JSON.stringify(newer) ? "unchanged" : "changed";
    totals[mark]++;
    if (mark !== "unchanged" && rows.length < max) {
      rows.push({ position, mark, previous: older ?? null, current: newer ?? null });
    }
  }
  return { run, checkFrom: earlier.state, checkTo: later.state, beforeProblems: earlier.issues, afterProblems: later.issues,
    totals, rows, omitted: coords.length - totals.unchanged - rows.length };
}

export function workshopRuns(input: Records, workshop: string, limit: number) {
  key(workshop);
  int(limit, 1, 200, "workshop report limit");
  const labels = new Set([...input.items.keys(), ...[...input.disputed.keys()].map(tag => tag.split("/")[0])]);
  const matched = Array.from(labels).sort().filter(run =>
    records(input, run, "palette").some(item => item.data.workshop === workshop));
  const totals = { ready: 0, pending: 0, unknown: 0, handoffs: 0, unresolved: 0 };
  const rows = [];
  for (const run of matched) {
    const view = inspectRun(input, run);
    totals[view.state]++;
    if (view.state === "unknown") {
      continue;
    }
    totals.handoffs += Number(view.handoff.valid);
    totals.unresolved += view.workshop.unresolved.length;
    if (rows.length < limit) {
      rows.push({ run, batch: view.batch, state: view.state,
        verified: view.evaluation.compared.length, missing: view.evaluation.skipped.length, issues: view.issues,
        originalSpools: Array.from(new Set(view.evidence.map(x => x.spool))) });
    }
  }
  return { workshop, totals, rows, omitted: matched.length - rows.length };
}

export function batchReport(input: Records, material: string, max: number) {
  key(material);
  int(max, 1, 200, "batch report limit");
  const alternatives = new Map<string, { producer: string; colors: string[]; run: string; evidence: ReturnType<typeof unique> }[]>();
  for (const run of Array.from(input.items.keys()).sort()) {
    const found = locatedRecords(input, run, "palette");
    for (const item of found) {
      if (item.data.batch !== material) {
        continue;
      }
      const options = alternatives.get(item.data.workshop) ?? [];
      options.push({ producer: item.data.workshop, colors: item.data.colors, run, evidence: unique(item.origins) });
      alternatives.set(item.data.workshop, options);
    }
  }
  const rows = Array.from(alternatives.values()).flat();
  return { batch: material, workshops: alternatives.size, total: rows.length, causes: rows.slice(0, max),
    omitted: Math.max(0, rows.length - max) };
}
