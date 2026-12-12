import { locatedRecords, unique, type Records } from "../custodians/catalogue.js";
import type { Evidence } from "../weft/spool.js";
import type { Palette, Pattern } from "../weft/contracts.js";
import type { Mismatch } from "./plot.js";

interface Considered {
  workshop: string;
  witness: string;
  condition: "accepted" | "repair";
  sources: Evidence[];
}

interface Recheck {
  point: Mismatch;
  condition: "accepted" | "repair" | "missing" | "not-independent" | "conflicting";
  witness: string | null;
  reason: string;
  sources: Evidence[];
  considered: Considered[];
}

export function materialReview(input: Records, pattern: Pattern, palette: Palette, mismatches: Mismatch[]) {
  const files = locatedRecords(input, pattern.run, "inspection");
  const index = new Map<string, typeof files>();
  for (const item of files) {
    const tag = item.data.row + "/" + item.data.line;
    const list = index.get(tag) ?? [];
    list.push(item);
    index.set(tag, list);
  }
  const points = new Set(mismatches.map(row => row.y + "/" + row.x));
  const examined: Recheck[] = [];
  const unused = [];
  for (const mis of mismatches) {
    const found = index.get(mis.y + "/" + mis.x) ?? [];
    const considered = found.map(item => ({ workshop: item.data.workshop, witness: item.data.witness,
      condition: item.data.condition, sources: item.origins }));
    const usable = considered.filter(item => item.workshop !== palette.workshop && item.witness !== palette.workshop);
    const sources = unique(found.flatMap(item => item.origins));
    if (!found.length) {
      examined.push({ point: mis, condition: "missing", witness: null, reason: "no independent witness recorded",
        sources: [], considered });
      continue;
    }
    if (!usable.length) {
      examined.push({ point: mis, condition: "not-independent", witness: found[0].data.witness,
        reason: "every witness belongs to the producing workshop", sources, considered });
      continue;
    }
    const verdicts = new Set(usable.map(item => item.condition));
    if (verdicts.size > 1) {
      // Two independent examiners reached opposite conclusions.  Neither is
      // allowed to displace the other by arrival or ordering; the coordinate
      // stays open and every physical source remains cited.
      examined.push({ point: mis, condition: "conflicting", witness: null,
        reason: "independent witnesses disagree", sources, considered });
      continue;
    }
    const condition = usable[0].condition;
    examined.push({ point: mis, condition, witness: usable[0].witness,
      reason: "independent witness agrees", sources, considered });
  }
  for (const x of files) {
    if (!points.has(x.data.row + "/" + x.data.line)) {
      unused.push({ row: x.data.row, column: x.data.line, witness: x.data.witness, condition: x.data.condition,
        sources: x.origins });
    }
  }
  return { examined, unresolved: examined.filter(x => x.condition !== "accepted"),
    unused, evidence: unique(examined.flatMap(x => x.sources)) };
}

export function acceptanceProof(input: Records, pattern: Pattern, palette: Palette) {
  const all = locatedRecords(input, pattern.run, "delivery");
  if (!all.length) {
    return { valid: false as const, reason: "no signed custody transfer", sources: [], considered: [] };
  }
  const reviewed = all.map(item => ({ handedFrom: item.data.handedFrom, receivedBy: item.data.receivedBy,
    catalogue: item.data.catalogue, sources: item.origins }));
  const accepted = all.filter(item => item.data.handedFrom === palette.workshop
    && item.data.receivedBy !== item.data.handedFrom);
  if (!accepted.length) {
    return { valid: false as const, reason: "wrong party accepting custody",
      sources: unique(all.flatMap(item => item.origins)), considered: reviewed };
  }
  const distinct = Array.from(new Map(accepted.map(item => [JSON.stringify(item.data), item])).values());
  if (distinct.length > 1) {
    return { valid: false as const, reason: "competing custody transfers",
      sources: unique(accepted.flatMap(item => item.origins)), considered: reviewed };
  }
  const row = accepted[0].data;
  return { valid: true as const, receiver: row.receivedBy, catalogue: row.catalogue,
    sources: unique(accepted.flatMap(item => item.origins)), considered: reviewed };
}
