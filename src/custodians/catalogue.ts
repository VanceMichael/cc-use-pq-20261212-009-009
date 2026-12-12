import { decodeSpool, type Spool, type Evidence } from "../weft/spool.js";
import { identity, type Data } from "../weft/contracts.js";
import { ceiling, int, key } from "../weft/index-cells.js";
export type Tagged<T extends Data = Data> = { data: T; origins: Evidence[] };
export type Located<T extends Data = Data> = Tagged<T> & { disputed: boolean };

export interface Records {
  items: Map<string, Tagged[]>;
  disputed: Map<string, Tagged[]>;
  spools: Map<number, Spool>;
  copies: Map<number, number>;
  variants: Map<number, Spool[]>;
  rejected: { position: number; spool: number | null; reason: string }[];
}
export function unique(data: Evidence[]) {
  return Array.from(new Map(data.map(x => [x.spool + "/" + x.section, x])).values())
    .sort((a, b) => a.spool - b.spool || a.section - b.section);
}

type Arrival = { spool: Spool; position: number };

// Two files that decode to the same readable records describe the same
// material even when their bytes differ (a re-layout, a repeated
// transmission).  The signature deliberately ignores layout and physical
// damage: those change how a spool was delivered, not what it says.
function contentSignature(spool: Spool) {
  return JSON.stringify(spool.items.map(row => [identity(row.data), row.data]));
}

function bestCopy(arrivals: Arrival[]) {
  return arrivals.toSorted((a, b) =>
    a.spool.failures.length - b.spool.failures.length
    || a.spool.fingerprint.localeCompare(b.spool.fingerprint, "en")
    || a.position - b.position)[0];
}

function preserves(source: Spool, target: Spool) {
  const known = new Map(source.items.map(row => [JSON.stringify([identity(row.data), row.data]), true]));
  return target.items.every(row => known.has(JSON.stringify([identity(row.data), row.data])));
}

export function catalogue(inputs: readonly Buffer[]): Records {
  if (inputs.length > ceiling.parts || inputs.reduce((n, buf) => n + buf.length, 0) > ceiling.input) {
    throw new RangeError("catalogue exceeds input quota");
  }
  const staged = new Map<number, Arrival[]>();
  const rejected: Records["rejected"] = [];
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
      rejected.push({ position, spool: null, reason: error.message });
    }
  }
  const chosen = new Map<number, Spool>();
  const copies = new Map<number, number>();
  const variants = new Map<number, Spool[]>();
  for (const [id, arrivals] of Array.from(staged).sort(([a], [b]) => a - b)) {
    const groups = new Map<string, Arrival[]>();
    for (const arrival of arrivals) {
      const signature = contentSignature(arrival.spool);
      const group = groups.get(signature) ?? [];
      group.push(arrival);
      groups.set(signature, group);
    }
    const reps = Array.from(groups.values()).map(bestCopy);
    const clean = reps.filter(item => item.spool.failures.length === 0);
    let accepted: Arrival[];
    if (groups.size === 1) {
      accepted = arrivals;
    } else {
      let winner: Arrival | undefined;
      if (clean.length === 1) {
        // Exactly one undamaged reading exists.  Every damaged retransmission
        // must fit inside it; a file that claims extra records cannot be
        // treated as mere damage and stays a genuine disagreement.
        winner = clean[0];
        const fits = reps.every(other => other === winner || preserves(winner!.spool, other.spool));
        if (!fits) {
          winner = undefined;
        }
      } else if (clean.length === 0) {
        // Only damaged readings arrived.  The unique maximal one preserves the
        // most independently readable records; a tie is a real disagreement.
        const maximal = reps.filter(candidate => reps.every(other =>
          other === candidate || preserves(candidate.spool, other.spool)));
        if (maximal.length === 1) {
          winner = maximal[0];
        }
      }
      if (!winner) {
        for (const arrival of arrivals) {
          rejected.push({ position: arrival.position, spool: id, reason: "same spool identifier has different original" });
        }
        continue;
      }
      accepted = groups.get(contentSignature(winner.spool))!;
      for (const arrival of arrivals) {
        if (accepted.includes(arrival)) {
          continue;
        }
        rejected.push({ position: arrival.position, spool: id,
          reason: preserves(winner.spool, arrival.spool)
            ? "damaged retransmission of a readable original"
            : "changed retransmission does not match the readable original" });
      }
    }
    const pick = canonical(accepted);
    // Every accepted physical credential is retained even if only the chosen
    // one is staged now.  A certificate pins bytes, and a converted copy may
    // arrive after the original without the original becoming unavailable.
    chosen.set(id, pick.spool);
    copies.set(id, arrivals.length - 1);
    variants.set(id, Array.from(new Set(accepted.map(item => item.spool))));
  }
  return arrange(chosen, copies, variants, rejected);
}

function canonical(arrivals: Arrival[]) {
  return arrivals.toSorted((a, b) =>
    a.spool.failures.length - b.spool.failures.length
    || a.spool.fingerprint.localeCompare(b.spool.fingerprint, "en")
    || a.position - b.position)[0];
}

function arrange(chosen: Map<number, Spool>, copies: Map<number, number>, variants: Map<number, Spool[]>,
  rejected: Records["rejected"]) {
  const items: Records["items"] = new Map();
  const disputed: Records["disputed"] = new Map();
  const candidates = new Map<string, Tagged[]>();
  let usedCells = 0;
  for (const [id, spool] of Array.from(chosen).sort(([a], [b]) => a - b)) {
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
      disputed.set(tag, slots);
      continue;
    }
    const item = slots[0];
    const list = items.get(item.data.run) ?? [];
    list.push(item);
    items.set(item.data.run, list);
  }
  for (const list of items.values()) {
    list.sort((a, b) => identity(a.data).localeCompare(identity(b.data), "en")
      || JSON.stringify(a.data).localeCompare(JSON.stringify(b.data), "en"));
  }
  rejected.sort((a, b) => a.position - b.position);
  return { items, disputed, spools: chosen, copies, variants, rejected };
}

export function records<K extends Data["type"]>(input: Records, run: string, type: K) {
  return (input.items.get(key(run)) ?? []).filter((e): e is Tagged<Extract<Data, { type: K }>> => e.data.type === type);
}

function order(a: Tagged, b: Tagged) {
  return JSON.stringify(a.data).localeCompare(JSON.stringify(b.data), "en")
    || (a.origins[0]?.spool ?? 0) - (b.origins[0]?.spool ?? 0)
    || (a.origins[0]?.section ?? 0) - (b.origins[0]?.section ?? 0);
}

// Every independent reading of a coordinate, including readings that were
// displaced by a competing record.  Callers can then decide what applies and
// still cite what did not.
export function locatedRecords<K extends Data["type"]>(input: Records, run: string, type: K): Located<Extract<Data, { type: K }>>[] {
  const label = key(run);
  const scope = label + "/";
  const output: Located<Extract<Data, { type: K }>>[] = [];
  for (const row of input.items.get(label) ?? []) {
    if (row.data.type === type) {
      output.push({ ...row, disputed: false } as Located<Extract<Data, { type: K }>>);
    }
  }
  for (const [tag, rows] of input.disputed) {
    if (!tag.startsWith(scope)) {
      continue;
    }
    for (const row of rows) {
      if (row.data.type === type) {
        output.push({ ...row, disputed: true } as Located<Extract<Data, { type: K }>>);
      }
    }
  }
  return output.sort(order);
}

// Rebuild the archive around explicitly chosen physical credentials.  Used
// when replaying a certificate that pinned the bytes it was issued against,
// even if an equivalent re-layout arrived afterwards.
export function pin(input: Records, preferred: ReadonlyMap<number, string>): Records {
  const chosen = new Map<number, Spool>();
  const variants = new Map<number, Spool[]>();
  for (const [id, list] of input.variants) {
    const want = preferred.get(id);
    const found = want === undefined ? undefined : list.find(spool => spool.fingerprint === want);
    const spool = found ?? input.spools.get(id);
    if (spool) {
      chosen.set(id, spool);
    }
    variants.set(id, list);
  }
  return arrange(chosen, new Map(input.copies), variants, [...input.rejected]);
}

export function disputeList(input: Records, run: string) {
  const scope = key(run) + "/";
  return Array.from(input.disputed).filter(([id]) => id.startsWith(scope)).sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([id, rows]) => ({ id, reason: "independent originals disagree for the same record",
      kinds: Array.from(new Set(rows.map(item => item.data.type))).sort(),
      origins: unique(rows.flatMap(item => item.origins)) }));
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
