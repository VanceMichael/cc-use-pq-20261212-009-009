import type { Data, Inspection, Tile } from "../src/weft/contracts.js";
import { spool } from "../src/weft/spool.js";

export function sample(
  run = "SILK-1",
  options: { reviewer?: string; condition?: Inspection["condition"]; limit?: number; receiver?: string; missing?: boolean } = {},
) {
  const tile: Tile = { type: "tile", run, stage: "master", y: 0, rows: 2, width: 3, colors: 2,
    indices: [0, 1, 0, 1, 0, 1] };
  const pattern: Data[] = [
    { type: "pattern", run, pattern: "RIVER", width: 3, height: 2, colors: ["RED", "BLUE"], maxMismatch: options.limit ?? 1 },
    tile,
  ];
  const workshop: Data[] = [
    { type: "palette", run, workshop: "NORTH", batch: "NATURAL-9", colors: ["BLUE", "RED"] },
    { ...tile, stage: "swatch", indices: [1, 0, 1, 0, 0, 0] },
  ];
  if (!options.missing) {
    workshop.push({ type: "inspection", run, line: 1, row: 1, workshop: options.reviewer ?? "SOUTH",
      witness: "EXAMINER", condition: options.condition ?? "accepted" });
  }
  const transfer: Data[] = [
    { type: "delivery", run, handedFrom: "NORTH", receivedBy: options.receiver ?? "ARCHIVE", catalogue: "SHOW-1" },
  ];
  return { pattern, workshop, transfer };
}

export function copySet(run?: string, options?: Parameters<typeof sample>[1]) {
  const f = sample(run, options);
  return [spool(1, 1, f.pattern), spool(2, 2, f.workshop), spool(3, 1, f.transfer)];
}
