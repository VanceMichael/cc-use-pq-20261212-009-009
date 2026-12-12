import { records, unique, type Records } from "../custodians/catalogue.js";
import type { Evidence } from "../weft/spool.js";
import type { Palette, Pattern } from "../weft/contracts.js";
import type { Mismatch } from "./plot.js";

interface Recheck {
  point: Mismatch;
  condition: "accepted" | "repair" | "missing" | "not-independent";
  witness: string | null;
  sources: Evidence[];
}

export function materialReview(input: Records, pattern: Pattern, palette: Palette, mismatches: Mismatch[]) {
  const files = records(input, pattern.run, "inspection");
  const index = new Map(files.map(x => [x.data.row + "/" + x.data.line, x]));
  const points = new Set(mismatches.map(row => row.y + "/" + row.x));
  const examined: Recheck[] = [];
  const unused = [];
  for (const mis of mismatches) {
    const result = index.get(mis.y + "/" + mis.x);
    const usable = result && result.data.workshop !== palette.workshop && result.data.witness !== palette.workshop;
    examined.push({ point: mis, condition: !result ? "missing" : !usable ? "not-independent" : result.data.condition,
      witness: result?.data.witness ?? null, sources: result?.origins ?? [] });
  }
  for (const x of files) {
    if (!points.has(x.data.row + "/" + x.data.line)) {
      unused.push({ row: x.data.row, column: x.data.line, witness: x.data.witness });
    }
  }
  return { examined, unresolved: examined.filter(x => x.condition !== "accepted"),
    unused, evidence: unique(examined.flatMap(x => x.sources)) };
}

export function acceptanceProof(input: Records, pattern: Pattern, palette: Palette) {
  const x = records(input, pattern.run, "delivery")[0];
  if (!x) {
    return { valid: false as const, reason: "no signed custody transfer", sources: [] };
  }
  const row = x.data;
  if (row.handedFrom !== palette.workshop || row.receivedBy === row.handedFrom) {
    return { valid: false as const, reason: "wrong party accepting custody", sources: x.origins };
  }
  return { valid: true as const, receiver: row.receivedBy, catalogue: row.catalogue, sources: x.origins };
}
