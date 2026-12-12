import { decodeSpool, type Spool, type Evidence } from "../weft/spool.js";
import { identity, type Data } from "../weft/contracts.js";
import { ceiling, int, key } from "../weft/index-cells.js";
export type Tagged<T extends Data = Data> = { data: T; origins: Evidence[] };

export interface Records {
  items: Map<string, Tagged[]>;
  disputed: Map<string, Tagged[]>;
  spools: Map<number, Spool>;
  copies: Map<number, number>;
  rejected: { position: number; spool: number | null; reason: string }[];
}
export function unique(data: Evidence[]) {
  return Array.from(new Map(data.map(x => [x.spool + "/" + x.section, x])).values())
    .sort((a, b) => a.spool - b.spool || a.section - b.section);
}

export function catalogue(inputs: readonly Buffer[]): Records {
  if (inputs.length > ceiling.parts || inputs.reduce((n, buf) => n + buf.length, 0) > ceiling.input) {
    throw new RangeError("catalogue exceeds input quota");
  }
  const staged = new Map<number, { spool: Spool; position: number }[]>();
  const output: Records = { items: new Map(), disputed: new Map(), spools: new Map(), copies: new Map(), rejected: [] };
  for (const [position, raw] of inputs.entries()) {
    try {
      const spool = decodeSpool(raw);
      const slot = staged.get(spool.id) ?? [];
      slot.push({ spool, position });
      staged.set(spool.id, slot);
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }
      output.rejected.push({ position, spool: null, reason: error.message });
    }
  }
  const candidates = new Map<string, Tagged[]>();
  let usedCells = 0;
  for (const [id, arrivals] of Array.from(staged).sort(([a], [b]) => a - b)) {
    const spool = arrivals[0].spool;
    if (arrivals.some(item => item.spool.fingerprint !== spool.fingerprint)) {
      for (const item of arrivals) {
        output.rejected.push({ position: item.position, spool: id, reason: "same spool identifier has different original" });
      }
      continue;
    }
    output.spools.set(id, spool);
    output.copies.set(id, arrivals.length - 1);
    for (const row of spool.items) {
      if (row.data.type === "tile") {
        usedCells += row.data.indices.length;
        if (usedCells > 550_000) {
          throw new RangeError("catalogue exceeds expanded sample budget");
        }
      }
      const tag = identity(row.data);
      const seen = candidates.get(tag) ?? [];
      const serialized = JSON.stringify(row.data);
      const old = seen.find(x => JSON.stringify(x.data) === serialized);
      if (old) {
        old.origins.push(row.origin);
      } else {
        seen.push({ data: row.data, origins: [row.origin] });
      }
      candidates.set(tag, seen);
    }
  }
  for (const [tag, slots] of candidates) {
    if (slots.length > 1) {
      output.disputed.set(tag, slots);
    } else {
      const item = slots[0];
      const list = output.items.get(item.data.run) ?? [];
      list.push(item);
      output.items.set(item.data.run, list);
    }
  }
  output.rejected.sort((a, b) => a.position - b.position);
  return output;
}

export function records<K extends Data["type"]>(input: Records, run: string, type: K) {
  return (input.items.get(key(run)) ?? []).filter((e): e is Tagged<Extract<Data, { type: K }>> => e.data.type === type);
}

export function disputeList(input: Records, run: string) {
  const scope = key(run) + "/";
  return Array.from(input.disputed).filter(([id]) => id.startsWith(scope)).sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([id, rows]) => ({ id, origins: unique(rows.flatMap(item => item.origins)) }));
}

export function survey(input: Records, max: number) {
  int(max, 1, 200, "archive diagnostic limit");
  const items = [];
  let total = 0;
  for (const row of input.rejected) {
    if (items.length < max) {
      items.push({ spool: row.spool, position: row.position, reason: row.reason, section: null });
    }
    total++;
  }
  for (const spool of input.spools.values()) {
    for (const part of spool.failures) {
      if (items.length < max) {
        items.push({ spool: spool.id, position: part.start, reason: part.reason, section: part.section });
      }
      total++;
    }
  }
  return { count: input.spools.size, dupeFiles: Array.from(input.copies.values()).reduce((a, b) => a + b, 0),
    runs: Array.from(input.items.keys()).sort(), disputed: Array.from(input.disputed.keys()).sort(), items, total,
    omitted: total - items.length };
}
