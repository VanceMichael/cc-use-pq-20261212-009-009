import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { ceiling, int } from "../weft/index-cells.js";
import { catalogue } from "./catalogue.js";

const envelope = Math.ceil(ceiling.input / 3) * 4 + 4 * 1024 * 1024;

export async function read(path: string, cap: number) {
  int(cap, 0, envelope, "input bytes");
  if (!path) {
    throw new RangeError("material path missing");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(cap)) {
      throw new RangeError("file type or size exceeds material bounds");
    }
    const buffer = Buffer.alloc(Number(before.size));
    let at = 0;
    while (at < buffer.length) {
      const { bytesRead } = await handle.read(buffer, at, buffer.length - at, at);
      if (!bytesRead) {
        throw new RangeError("material shortened in read");
      }
      at += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new RangeError("material changed during read");
    }
    return buffer;
  } finally {
    await handle.close();
  }
}

export async function assets(names: string[]) {
  if (!names.length || names.length > ceiling.parts) {
    throw new RangeError("supply one to thirty-two spools");
  }
  let available: number = ceiling.input;
  const raw = [];
  for (const file of names) {
    const current = await read(file, Math.min(available, ceiling.tape));
    available -= current.length;
    raw.push(current);
  }
  return { raw, input: catalogue(raw) };
}

export async function json(path: string, transferred = false) {
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await read(path, transferred ? envelope : 4 * 1024 * 1024))) as unknown;
}
