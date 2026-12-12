import { ceiling, int } from "../weft/index-cells.js";
import { decodeSpool, sha } from "../weft/spool.js";
import { catalogue, type Records } from "../custodians/catalogue.js";
import { verify, readSeal, object } from "./proofs.js";

export function bundle(input: Records, raw: Buffer[], seal: unknown, limit: number) {
  int(limit, 1, ceiling.input, "bundle limit");
  if (!verify(input, seal).ok) {
    return { ready: false as const, reason: "cannot verify the handoff certificate" };
  }
  const receipt = readSeal(seal);
  const byDigest = new Map(raw.map(bytes => [sha(bytes), bytes]));
  let bytes = 0;
  const parts = [];
  for (const row of receipt.originals) {
    const found = byDigest.get(row.sha256);
    if (!found) {
      return { ready: false as const, reason: "original not in cache", spool: row.id };
    }
    bytes += found.length;
    parts.push({ spool: row.id, bytes: found });
  }
  if (bytes > limit) {
    return { ready: false as const, reason: "transfer cap too small", bytes };
  }
  if (!verify(catalogue(parts.map(x => x.bytes)), receipt).ok) {
    return { ready: false as const, reason: "handoff does not replay on its own" };
  }
  return { ready: true as const, bytes, receipt, parts };
}

export function receive(input: unknown) {
  try {
    const data = object(input, ["receipt", "parts", "bytes"]);
    const receipt = readSeal(data.receipt);
    if (!Array.isArray(data.parts) || !data.parts.length || data.parts.length !== receipt.originals.length) {
      throw new RangeError("transfer is missing originals");
    }
    const planned = new Map(receipt.originals.map(x => [x.id, x.sha256]));
    let remaining = int(data.bytes, 1, ceiling.input, "transfer bytes");
    const found = new Map<number, Buffer>();
    for (const part of data.parts) {
      const row = object(part, ["spool", "payload"]);
      const spool = int(row.spool, 1, 0xffffffff, "pallet number");
      if (!planned.has(spool) || found.has(spool)) {
        throw new RangeError("duplicate or unexpected original");
      }
      const payload = row.payload;
      if (typeof payload !== "string" || !payload.length || payload.length > Math.ceil(Math.min(remaining, ceiling.tape) / 3) * 4
          || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
        throw new RangeError("invalid encoded material");
      }
      const bytes = Buffer.from(payload, "base64");
      if (bytes.toString("base64") !== payload || bytes.length > remaining || bytes.length > ceiling.tape
          || sha(bytes) !== planned.get(spool) || decodeSpool(bytes).id !== spool) {
        throw new RangeError("physical transfer did not match its citation");
      }
      remaining -= bytes.length;
      found.set(spool, bytes);
    }
    if (remaining !== 0) {
      throw new RangeError("incorrect transfer volume");
    }
    return verify(catalogue(Array.from(found.values())), receipt);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    return { ok: false as const, reason: error.message };
  }
}

export function lostParts(input: Records, raw: unknown, max: number) {
  int(max, 1, 200, "source result cap");
  const receipt = readSeal(raw);
  const physical = new Map(receipt.originals.map(row => {
    const place = input.spools.get(row.id);
    return [row.id, { physical: place, expected: row.sha256,
      records: new Map(place?.items.map(item => [item.origin.section, item]) ?? []) }];
  }));
  const totals = { confirmed: 0, lost: 0, "spool changed": 0, "section lost": 0, "section changed": 0 };
  const rows = [];
  for (const ref of receipt.sources) {
    const group = physical.get(ref.spool)!;
    const match = group.records.get(ref.section);
    const state = !group.physical ? "lost" : !match ? "section lost"
      : match.origin.digest !== ref.digest || match.origin.offset !== ref.offset || match.origin.bytes !== ref.bytes ? "section changed"
      : group.physical.fingerprint !== group.expected ? "spool changed" : "confirmed";
    totals[state]++;
    if (rows.length < max) {
      rows.push({ ref, state, current: match?.origin ?? null });
    }
  }
  return { run: receipt.run, totals, omitted: receipt.sources.length - rows.length, rows };
}
