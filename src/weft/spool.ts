import { createHash } from "node:crypto";
import { int, ceiling } from "./index-cells.js";
import { type Data, packRecord, unpackRecord } from "./contracts.js";

const magic = Buffer.from("WVT7");
const rowSize = 22;
const head = 56;

export const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const fast = (b: Buffer) => Buffer.from(sha(b).slice(0, 16), "hex");

export interface Evidence {
  spool: number;
  section: number;
  offset: number;
  bytes: number;
  digest: string;
}
export type Indexed = { data: Data; origin: Evidence };
export interface Spool {
  id: number;
  layout: 1 | 2;
  fingerprint: string;
  items: Indexed[];
  failures: Array<{ section: number; start: number; reason: string }>;
}

export function spool(id: number, layout: 1 | 2, records: Data[]) {
  int(id, 1, 0xffffffff, "spool number");
  int(layout, 1, 2, "layout");
  int(records.length, 0, ceiling.rows, "number of sections");
  const items = records.map(record => packRecord(record, layout));
  const directory = Buffer.alloc(rowsBytes(items.length));
  const first = head + directory.length;
  const end = items.reduce((sum, row) => sum + row.data.length, first);
  int(end, head, ceiling.tape, "spool length");
  let place = first;
  items.forEach(({ category, data }, i) => {
    const offset = i * rowSize;
    directory.writeUInt32BE(i + 1, offset);
    directory[offset + 4] = category;
    directory.writeUInt32BE(place, offset + 6);
    directory.writeUInt32BE(int(data.length, 1, ceiling.payload, "section byte count"), offset + 10);
    fast(data).copy(directory, offset + 14);
    place += data.length;
  });
  const header = Buffer.alloc(head);
  magic.copy(header);
  header[4] = layout;
  header.writeUInt32BE(id, 8);
  header.writeUInt32BE(items.length, 12);
  header.writeUInt32BE(first, 16);
  header.writeUInt32BE(end, 20);
  Buffer.from(sha(directory), "hex").copy(header, 24);
  return Buffer.concat([header, directory, ...items.map(row => row.data)], end);
}

function rowsBytes(rows: number) {
  return rowSize * rows;
}

function parseHead(bytes: Buffer) {
  int(bytes.length, head, ceiling.tape, "spool length");
  if (!bytes.subarray(0, 4).equals(magic)) {
    throw new RangeError("unrecognized spool");
  }
  const layout = int(bytes[4], 1, 2, "layout") as 1 | 2;
  if (bytes[5] || bytes.readUInt16BE(6)) {
    throw new RangeError("unsupported spool flags");
  }
  const id = int(bytes.readUInt32BE(8), 1, 0xffffffff, "spool number");
  const size = int(bytes.readUInt32BE(12), 0, ceiling.rows, "number of sections");
  const first = bytes.readUInt32BE(16);
  const end = int(bytes.readUInt32BE(20), first, ceiling.tape, "declared length");
  if (first !== head + rowsBytes(size) || first > bytes.length || bytes.length > end) {
    throw new RangeError("spool directory outside physical bounds");
  }
  const directory = bytes.subarray(head, first);
  if (sha(directory) !== bytes.toString("hex", 24, head)) {
    throw new RangeError("spool directory digest changed");
  }
  return { layout, id, size, first, directory };
}

interface Slot {
  index: number;
  section: number;
  offset: number;
  length: number;
  key: number;
  payload: Buffer;
  digest: Buffer;
  intact: boolean;
}

// Directory rows describe absolute physical ranges. Their row order is not
// meaningful, so every decision here is made from physical offsets and record
// content: the same spool decodes identically however its directory is written.
export function decodeSpool(input: Buffer): Spool {
  const p = parseHead(input);
  const out: Spool = { id: p.id, layout: p.layout, fingerprint: sha(input), items: [], failures: [] };
  const failures = out.failures;
  const report = (section: number, start: number, reason: string) => failures.push({ section, start, reason });
  const slots: Slot[] = [];
  for (let i = 0; i < p.size; i++) {
    const row = i * rowSize;
    const section = p.directory.readUInt32BE(row);
    const offset = p.directory.readUInt32BE(row + 6);
    const length = p.directory.readUInt32BE(row + 10);
    const key = p.directory[row + 4];
    if (!section || section > p.size) {
      report(section, offset, "invalid or repeated section index");
      continue;
    }
    if (p.directory[row + 5] || offset < p.first || length < 1 || length > ceiling.payload
        || offset > input.length || length > input.length - offset) {
      report(section, offset, "section outside physical range");
      continue;
    }
    const payload = input.subarray(offset, offset + length);
    const digest = p.directory.subarray(row + 14, row + 22);
    slots.push({ index: i, section, offset, length, key, payload, digest, intact: fast(payload).equals(digest) });
  }
  const groups = new Map<number, Slot[]>();
  for (const slot of slots) {
    const list = groups.get(slot.section) ?? [];
    list.push(slot);
    groups.set(slot.section, list);
  }
  const chosen: Slot[] = [];
  for (const [section, list] of Array.from(groups).sort(([a], [b]) => a - b)) {
    list.sort((a, b) => Number(b.intact) - Number(a.intact) || a.offset - b.offset || a.length - b.length
      || a.key - b.key || Buffer.compare(a.digest, b.digest) || a.index - b.index);
    const [best, ...rest] = list;
    chosen.push(best);
    for (const extra of rest) {
      report(section, extra.offset, extra.intact ? "invalid or repeated section index" : "section payload digest changed");
    }
  }
  const ordered = chosen.sort((a, b) => a.offset - b.offset || a.section - b.section
    || a.length - b.length || a.index - b.index);
  const readable: Slot[] = [];
  let previous = p.first;
  for (const slot of ordered) {
    if (!slot.intact) {
      report(slot.section, slot.offset, "section payload digest changed");
      continue;
    }
    if (slot.offset < previous) {
      report(slot.section, slot.offset, "section range overlaps another section");
      continue;
    }
    previous = slot.offset + slot.length;
    readable.push(slot);
  }
  let budget = 210_000;
  for (const slot of readable) {
    try {
      const data = unpackRecord(slot.key, slot.payload, p.layout);
      if (data.type === "tile") {
        if (data.indices.length > budget) {
          throw new RangeError("expanded cell budget exhausted");
        }
        budget -= data.indices.length;
      }
      out.items.push({ data, origin: { spool: p.id, section: slot.section, offset: slot.offset,
        bytes: slot.length, digest: sha(slot.payload) } });
    } catch (error) {
      if (!(error instanceof RangeError || error instanceof SyntaxError || error instanceof TypeError)) {
        throw error;
      }
      report(slot.section, slot.offset, error.message);
    }
  }
  out.items.sort((a, b) => a.origin.section - b.origin.section);
  failures.sort((a, b) => a.section - b.section || a.start - b.start || a.reason.localeCompare(b.reason, "en"));
  return out;
}
