export const ceiling = {
  input: 24 * 1024 * 1024,
  tape: 6 * 1024 * 1024,
  parts: 32,
  rows: 2048 + 1024,
  cloth: 96000,
  payload: 40 * 1024,
} as const;

export function int(x: unknown, l: number, h: number, label: string): number {
  if (typeof x !== "number" || !Number.isSafeInteger(x) || x < l || x > h) {
    throw new RangeError("invalid " + label);
  }
  return x;
}

export function key(x: unknown) {
  if (typeof x !== "string" || !/^[A-Z][A-Z0-9-]{0,27}$/.test(x)) {
    throw new RangeError("invalid inventory code");
  }
  return x;
}

function bits(palette: number): number {
  int(palette, 2, 16, "palette size");
  return Math.ceil(Math.log2(palette));
}

export function compressCells(cells: number[], palette: number) {
  const width = bits(palette);
  int(cells.length, 1, ceiling.cloth, "cell count");
  const packed = Buffer.alloc(Math.ceil(cells.length * width / 8));
  let at = 0;
  for (const index of cells) {
    int(index, 0, palette - 1, "palette reference");
    for (let shift = width - 1; shift >= 0; shift--, at++) {
      packed[at >> 3] |= ((index >> shift) & 1) << (7 - at % 8);
    }
  }
  return packed;
}

export function expandCells(packed: Buffer, n: number, palette: number) {
  const width = bits(palette);
  int(n, 1, ceiling.cloth, "cell count");
  const used = n * width;
  const size = Math.ceil(used / 8);
  if (size !== packed.length) {
    throw new RangeError("wrong packed cell count");
  }
  const pad = 8 * size - used;
  if (pad && packed[size - 1] & ((1 << pad) - 1)) {
    throw new RangeError("nonzero unused cell bits");
  }
  const output = new Uint8Array(n);
  let at = 0;
  for (let i = 0; i < n; i++) {
    let value = 0;
    for (let j = 0; j < width; j++, at++) {
      value = value * 2 + ((packed[at >> 3] >> (7 - at % 8)) & 1);
    }
    output[i] = int(value, 0, palette - 1, "palette reference");
  }
  return output;
}

export function expandDirect(raw: Buffer, count: number, palette: number) {
  int(palette, 2, 16, "palette size");
  int(count, 1, ceiling.cloth, "cell count");
  if (raw.length !== count) {
    throw new RangeError("wrong direct cell count");
  }
  if (raw.some(color => color >= palette)) {
    throw new RangeError("unknown direct cell color");
  }
  return Uint8Array.from(raw);
}
