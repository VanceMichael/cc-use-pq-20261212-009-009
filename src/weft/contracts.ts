import { ceiling, int, key, compressCells, expandCells, expandDirect } from "./index-cells.js";

export type Pattern = {
  type: "pattern"; run: string; pattern: string; width: number; height: number; colors: string[]; maxMismatch: number;
};
export type Palette = { type: "palette"; run: string; colors: string[]; workshop: string; batch: string };
export type Tile = {
  type: "tile"; run: string; stage: "master" | "swatch"; y: number; rows: number; width: number; colors: number; indices: number[];
};
export type Inspection = {
  type: "inspection"; run: string; line: number; row: number; condition: "accepted" | "repair";
  witness: string; workshop: string;
};
export type Delivery = { type: "delivery"; run: string; handedFrom: string; receivedBy: string; catalogue: string };
export type Data = Pattern | Palette | Tile | Inspection | Delivery;
export const labels = ["pattern", "palette", "tile", "inspection", "delivery"] as const;

function codes(input: unknown) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 16) {
    throw new RangeError("wrong number of swatches");
  }
  const list = input.map(key);
  if (new Set(list).size !== list.length) {
    throw new RangeError("duplicate swatch code");
  }
  return list;
}

function object(input: unknown, names: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new RangeError("expected a material record");
  }
  const row = input as Record<string, unknown>;
  if (names.length !== Object.keys(row).length || !names.every(name => Object.hasOwn(row, name))) {
    throw new RangeError("material record fields differ");
  }
  return row;
}

function metadata(type: Exclude<Data["type"], "tile">, input: unknown): Data {
  if (type === "pattern") {
    const row = object(input, ["run", "pattern", "width", "height", "colors", "maxMismatch"]);
    const width = int(row.width, 1, 500, "pattern width");
    const height = int(row.height, 1, 400, "pattern height");
    int(width * height, 1, ceiling.cloth, "pattern cells");
    return { type, run: key(row.run), pattern: key(row.pattern), width, height, colors: codes(row.colors),
      maxMismatch: int(row.maxMismatch, 0, width * height, "tolerated mismatch") };
  }
  if (type === "palette") {
    const row = object(input, ["run", "colors", "batch", "workshop"]);
    return { type, run: key(row.run), colors: codes(row.colors), batch: key(row.batch), workshop: key(row.workshop) };
  }
  if (type === "inspection") {
    const row = object(input, ["run", "line", "row", "witness", "workshop", "condition"]);
    if (row.condition !== "accepted" && row.condition !== "repair") {
      throw new RangeError("unknown inspection outcome");
    }
    return { type, run: key(row.run), line: int(row.line, 0, 499, "inspection column"),
      row: int(row.row, 0, 399, "inspection row"), witness: key(row.witness), workshop: key(row.workshop),
      condition: row.condition };
  }
  const row = object(input, ["run", "handedFrom", "receivedBy", "catalogue"]);
  const handedFrom = key(row.handedFrom);
  const receivedBy = key(row.receivedBy);
  if (handedFrom === receivedBy) {
    throw new RangeError("independent receiver required");
  }
  return { type, run: key(row.run), handedFrom, receivedBy, catalogue: key(row.catalogue) };
}

function validTile(row: Tile) {
  int(row.y, 0, 399, "first row");
  int(row.rows, 1, 400 - row.y, "tile height");
  int(row.width, 1, 500, "tile width");
  int(row.colors, 2, 16, "tile color count");
  int(row.width * row.rows, 1, ceiling.cloth, "tile cells");
  if (row.stage !== "master" && row.stage !== "swatch") {
    throw new RangeError("unknown tile stage");
  }
}

export function packRecord(row: Data, version: 1 | 2) {
  const category = int(labels.indexOf(row.type) + 1, 1, labels.length, "file record category");
  if (row.type !== "tile") {
    const { type, ...fields } = row;
    const valid = metadata(type, fields);
    const { type: _, ...value } = valid;
    return { category, data: Buffer.from(JSON.stringify(value)) };
  }
  validTile(row);
  int(row.indices.length, row.rows * row.width, row.rows * row.width, "correct index count");
  const run = Buffer.from(key(row.run), "ascii");
  const physical = Buffer.alloc(9);
  physical[0] = run.length;
  physical[1] = row.stage === "master" ? 0 : 1;
  physical.writeUInt16BE(row.y, 2);
  physical.writeUInt16BE(row.rows, 4);
  physical.writeUInt16BE(row.width, 6);
  physical[8] = row.colors;
  const raw = version === 2 ? compressCells(row.indices, row.colors) : Buffer.from(row.indices.map(x => int(x, 0, row.colors - 1, "palette reference")));
  return { category, data: Buffer.concat([physical, run, raw]) };
}

export function unpackRecord(category: number, payload: Buffer, version: 1 | 2) {
  const label = labels[category - 1];
  if (!label) {
    throw new RangeError("unknown record category");
  }
  if (label !== "tile") {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    return metadata(label, JSON.parse(decoded));
  }
  if (payload.length <= 9 || payload[0] < 1 || payload[0] > 28 || payload[0] + 9 >= payload.length || payload[1] > 1) {
    throw new RangeError("invalid tile header");
  }
  const name = payload.subarray(9, 9 + payload[0]);
  if (name.some(x => x > 127)) {
    throw new RangeError("tile ID not ASCII");
  }
  const row: Tile = { type: "tile", run: key(name.toString("ascii")), stage: payload[1] ? "swatch" : "master",
    y: payload.readUInt16BE(2), rows: payload.readUInt16BE(4), width: payload.readUInt16BE(6), colors: payload[8], indices: [] };
  validTile(row);
  const bytes = payload.subarray(9 + payload[0]);
  row.indices = Array.from(version === 2 ? expandCells(bytes, row.width * row.rows, row.colors)
    : expandDirect(bytes, row.width * row.rows, row.colors));
  return row;
}

export function identity(row: Data) {
  switch (row.type) {
    case "pattern":
    case "palette":
    case "delivery":
      return row.run + "/" + row.type;
    case "tile":
      return row.run + "/" + row.type + "/" + row.stage + "/" + row.y;
    case "inspection":
      return row.run + "/" + row.type + "/" + row.row + "/" + row.line;
  }
}
