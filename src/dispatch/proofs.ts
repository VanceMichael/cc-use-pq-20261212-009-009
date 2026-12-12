import { ceiling, int, key } from "../weft/index-cells.js";
import { decodeSpool, sha, type Evidence } from "../weft/spool.js";
import { inspectRun } from "../review/permit.js";
import type { Records } from "../custodians/catalogue.js";
import { pin } from "../custodians/catalogue.js";

export interface SealBody {
  run: string;
  pattern: string;
  receiver: string;
  catalogue: string;
  compared: number;
  adjusted: number;
  originals: { id: number; sha256: string }[];
  sources: Evidence[];
}

export interface Seal extends SealBody {
  version: "sample-cert/7";
  checksum: string;
}

function checksum(data: SealBody) {
  return sha(JSON.stringify(data));
}

export function certify(input: Records, run: string) {
  const report = inspectRun(input, run);
  if (report.state !== "ready" || !report.handoff.valid) {
    return null;
  }
  const sources = report.evidence;
  const originals = Array.from(new Set(sources.map(x => x.spool))).map(id => ({ id, sha256: input.spools.get(id)!.fingerprint }));
  const data = { run, pattern: report.template, receiver: report.handoff.receiver, catalogue: report.handoff.catalogue,
    compared: report.evaluation.total, adjusted: report.evaluation.mismatches.length, originals, sources };
  return readSeal({ version: "sample-cert/7", ...data, checksum: checksum(data) });
}

function hex(raw: unknown) {
  if (typeof raw !== "string" || !/^[0-9a-f]{64}$/.test(raw)) {
    throw new RangeError("invalid evidence checksum");
  }
  return raw;
}

export function object(raw: unknown, names: string[]) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new RangeError("expected independent scope object");
  }
  const values = raw as Record<string, unknown>;
  if (names.length !== Object.keys(values).length || names.some(key => !Object.hasOwn(values, key))) {
    throw new RangeError("unexpected scope fields");
  }
  return values;
}

function sources(raw: unknown, originals: Set<number>) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 9600) {
    throw new RangeError("invalid source references");
  }
  const results: Evidence[] = [];
  for (const row of raw) {
    const item = object(row, ["spool", "section", "offset", "bytes", "digest"]);
    const spool = int(item.spool, 1, 0xffffffff, "source spool");
    const section = int(item.section, 1, ceiling.rows, "source number");
    const offset = int(item.offset, 56, ceiling.tape - 1, "source offset");
    const length = int(item.bytes, 1, Math.min(ceiling.payload, ceiling.tape - offset), "source length");
    if (!originals.has(spool)) {
      throw new RangeError("source not declared in archive");
    }
    const prior = results.at(-1);
    if (prior && (prior.spool > spool || prior.spool === spool && prior.section >= section)) {
      throw new RangeError("physical evidence must be unique and ordered");
    }
    results.push({ spool, section, offset, bytes: length, digest: hex(item.digest) });
  }
  return results;
}

export function readSeal(raw: unknown): Seal {
  const data = object(raw, ["version", "run", "pattern", "receiver", "catalogue", "compared", "adjusted", "originals", "sources", "checksum"]);
  if (data.version !== "sample-cert/7" || !Array.isArray(data.originals) || !data.originals.length || data.originals.length > ceiling.parts) {
    throw new RangeError("unsupported production receipt");
  }
  let previous = 0;
  const originals = data.originals.map(row => {
    const source = object(row, ["id", "sha256"]);
    const id = int(source.id, previous + 1, 0xffffffff, "original id");
    previous = id;
    return { id, sha256: hex(source.sha256) };
  });
  const compared = int(data.compared, 1, ceiling.cloth, "cell comparison count");
  const value = { run: key(data.run), pattern: key(data.pattern), receiver: key(data.receiver), catalogue: key(data.catalogue), compared,
    adjusted: int(data.adjusted, 0, compared, "adjustment count"), originals,
    sources: sources(data.sources, new Set(originals.map(row => row.id))) };
  const signature = hex(data.checksum);
  if (checksum(value) !== signature) {
    throw new RangeError("production receipt digest differs");
  }
  return { version: data.version, ...value, checksum: signature };
}

export function verify(input: Records, raw: unknown) {
  let saved;
  try {
    saved = readSeal(raw);
  } catch (err) {
    if (!(err instanceof RangeError)) {
      throw err;
    }
    return { ok: false as const, reason: err.message };
  }
  const originals = saved.originals.filter(record =>
    !(input.variants.get(record.id) ?? []).some(spool => spool.fingerprint === record.sha256));
  if (originals.length) {
    return { ok: false as const, reason: "missing or changed originals", targets: originals.map(x => x.id) };
  }
  // The certificate names the bytes it was issued against.  An equivalent
  // re-layout may also be present, but replaying must resolve every cited
  // original to exactly those bytes, regardless of which copy arrived first.
  const pinned = pin(input, new Map(saved.originals.map(row => [row.id, row.sha256])));
  const current = certify(pinned, saved.run);
  if (!current) {
    return { ok: false as const, reason: "result cannot be replayed" };
  }
  if (current.checksum !== saved.checksum) {
    return { ok: false as const, reason: "result cannot be replayed" };
  }
  return { ok: true as const };
}

export function prove(seal: unknown, index: number, file: Buffer) {
  const expected = readSeal(seal);
  const position = expected.sources[int(index, 1, expected.sources.length, "proof position") - 1];
  const read = decodeSpool(file);
  if (read.id !== position.spool || expected.originals.find(row => row.id === position.spool)?.sha256 !== read.fingerprint) {
    return { ok: false as const, reason: "different physical source" };
  }
  const source = read.items.find(x => x.origin.section === position.section);
  if (!source || source.origin.offset !== position.offset || source.origin.bytes !== position.bytes
      || source.origin.digest !== position.digest) {
    return { ok: false as const, reason: "missing original fragment" };
  }
  return { ok: true as const, origin: position, category: source.data.type, run: source.data.run };
}
