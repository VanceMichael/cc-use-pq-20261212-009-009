import type { Evidence } from "../weft/spool.js";

const compareOrigin = (a: Evidence, b: Evidence) => a.spool - b.spool || a.section - b.section;
import { int, key } from "../weft/index-cells.js";
import type { Records } from "./catalogue.js";
import { identity } from "../weft/contracts.js";

export function priorCandidates(collection: Records, run: string, max: number) {
  key(run);
  int(max, 1, 200, "trace summary cap");
  const all = collection.items.get(run) ?? [];
  const prefix = run + "/";
  const disputed = Array.from(collection.disputed).filter(([key]) => key.startsWith(prefix));
  const ready = all.map(row => ({ tag: identity(row.data), category: row.data.type, scope: "single-original-group",
    candidates: [{ category: row.data.type, origins: row.origins.toSorted(compareOrigin) }] }));
  const rival = disputed.map(([tag, groups]) => ({ tag, category: groups[0].data.type, scope: "competing-originals",
    candidates: groups.map(row => ({ category: row.data.type, origins: row.origins.toSorted(compareOrigin) })) }));
  const merged = ready.concat(rival).sort((a, b) => a.tag.localeCompare(b.tag, "en"));
  return { run, accepted: ready.length, contested: rival.length, rows: merged.slice(0, max),
    remaining: Math.max(0, merged.length - max) };
}

export function knownSources(collection: Records, run: string, max: number) {
  key(run);
  int(max, 1, 200, "trace summary cap");
  const known = collection.items.get(run) ?? [];
  const references = new Map<number, { categories: Set<string>; position: Set<number>; conflicted: number }>();
  function mark(id: number, section: number, kind: string, contested: boolean) {
    const group = references.get(id) ?? { categories: new Set<string>(), position: new Set<number>(), conflicted: 0 };
    group.categories.add(kind);
    group.position.add(section);
    group.conflicted += Number(contested);
    references.set(id, group);
  }
  for (const row of known) {
    for (const origin of row.origins) {
      mark(origin.spool, origin.section, row.data.type, false);
    }
  }
  const prefix = run + "/";
  for (const [tag, rows] of collection.disputed) {
    if (!tag.startsWith(prefix)) {
      continue;
    }
    for (const row of rows) {
      for (const ref of row.origins) {
        mark(ref.spool, ref.section, row.data.type, true);
      }
    }
  }
  const rows = [];
  let slots = max;
  let totalFailures = 0;
  for (const [id, group] of Array.from(references).sort(([a], [b]) => a - b)) {
    const file = collection.spools.get(id)!;
    const failures = file.failures.slice(0, slots);
    rows.push({ id, version: file.layout, categories: Array.from(group.categories).sort(),
      positions: Array.from(group.position).sort((a, b) => a - b), rejected: file.failures.length,
      physical: failures, conflicting: group.conflicted });
    totalFailures += file.failures.length;
    slots -= failures.length;
  }
  return { run, sources: rows, totalFailures, notShown: totalFailures - (max - slots) };
}
