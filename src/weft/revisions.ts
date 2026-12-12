import { decodeSpool, spool, type Indexed } from "./spool.js";
import { ceiling, int } from "./index-cells.js";

function index(input: Indexed[]) {
  return new Map(input.map(row => [row.origin.section, row]));
}

export function inspectSection(input: Buffer, section: number) {
  int(section, 1, ceiling.rows, "section id");
  const current = decodeSpool(input);
  const row = current.items.find(row => row.origin.section === section);
  if (!row) {
    return { found: false as const, spool: current.id, errors: current.failures.filter(item => item.section === section) };
  }
  return { found: true as const, spool: current.id, document: row.data, origin: row.origin, extent: current.fingerprint };
}

export function delta(before: Buffer, after: Buffer, limit: number) {
  int(limit, 1, 200, "revision result cap");
  const a = decodeSpool(before);
  const b = decodeSpool(after);
  if (a.id !== b.id) {
    return { paired: false as const, reason: "different spool id" };
  }
  const x = index(a.items);
  const y = index(b.items);
  const statuses = { same: 0, content: 0, positions: 0, missing: 0, added: 0 };
  const items = [];
  for (const id of Array.from(new Set([...x.keys(), ...y.keys()])).sort((a, b) => a - b)) {
    const old = x.get(id);
    const current = y.get(id);
    const status = !old ? "added" : !current ? "missing" : JSON.stringify(old.data) !== JSON.stringify(current.data)
      ? "content" : JSON.stringify(old.origin) === JSON.stringify(current.origin) ? "same" : "positions";
    statuses[status]++;
    if (status !== "same" && items.length < limit) {
      items.push({ section: id, status, old: old?.origin ?? null, current: current?.origin ?? null });
    }
  }
  const changed = statuses.content + statuses.positions + statuses.missing + statuses.added;
  return { paired: true as const, id: a.id, oldLayout: a.layout, currentLayout: b.layout, statuses,
    fromFailures: a.failures, toFailures: b.failures, items, omitted: changed - items.length };
}

export function saveOtherLayout(raw: Buffer, layout: 1 | 2) {
  if (layout !== 1 && layout !== 2) {
    throw new RangeError("invalid material layout");
  }
  const previous = decodeSpool(raw);
  if (previous.failures.length) {
    return { converted: false as const, reason: "input has physical failures", faults: previous.failures };
  }
  const initial = previous.items.map(row => row.data);
  const result = spool(previous.id, layout, initial);
  const checked = decodeSpool(result);
  if (checked.failures.length || JSON.stringify(initial) !== JSON.stringify(checked.items.map(x => x.data))) {
    return { converted: false as const, reason: "converted spool had changed records", faults: checked.failures };
  }
  return { converted: true as const, id: previous.id, earlier: previous.layout, now: checked.layout,
    from: previous.fingerprint, through: checked.fingerprint, bytes: result };
}
