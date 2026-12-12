import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { copySet, sample } from "../examples/sample.js";
import { catalogue } from "../src/custodians/catalogue.js";
import { assets, read } from "../src/custodians/load.js";
import { bundle, lostParts, receive } from "../src/dispatch/bundle.js";
import { planDispatch } from "../src/dispatch/desk.js";
import { certify, prove, readSeal, verify } from "../src/dispatch/proofs.js";
import { command } from "../src/main.js";
import { spool } from "../src/weft/spool.js";

function sealedCopy() {
  const raw = copySet();
  const records = catalogue(raw);
  const seal = certify(records, "SILK-1");
  assert.ok(seal);
  const size = raw.reduce((sum, item) => sum + item.length, 0);
  return { raw, records, seal, size };
}

test("certificate references can be rechecked against the correct physical spool and order", () => {
  const { raw, records, seal } = sealedCopy();
  assert.equal(seal.receiver, "ARCHIVE");
  assert.equal(seal.compared, 6);
  assert.equal(seal.adjusted, 1);
  assert.deepEqual(seal.originals.map(source => source.id), [1, 2, 3]);
  assert.deepEqual(verify(records, seal), { ok: true });
  const part = prove(seal, 1, raw[0]);
  assert.equal(part.ok, true);
  if (!part.ok) throw new Error("first source not proven");
  assert.equal(part.origin.spool, 1);
  assert.equal(part.category, "pattern");
  assert.deepEqual(prove(seal, 1, raw[1]), { ok: false, reason: "different physical source" });
  assert.throws(() => prove(seal, 0, raw[0]), /proof position/);
});

test("a certificate cannot silently adopt changes to its declared business totals", () => {
  const { seal, records } = sealedCopy();
  const changed = { ...seal, adjusted: 0 };
  assert.throws(() => readSeal(changed), /receipt digest differs/);
  assert.deepEqual(verify(records, changed), { ok: false, reason: "production receipt digest differs" });
  assert.throws(() => readSeal({ ...seal, originals: [...seal.originals].reverse() }), /original id/);
  assert.throws(() => readSeal({ ...seal, sources: [...seal.sources, seal.sources.at(-1)] }), /unique and ordered/);
});

test("a readable substitute and absent sections produce separate recovery classifications", () => {
  const { raw, seal } = sealedCopy();
  const cut = raw[1].subarray(0, -4);
  const report = lostParts(catalogue([raw[0], cut]), seal, 2);
  assert.equal(report.totals.confirmed, 2);
  assert.equal(report.totals["spool changed"], 2);
  assert.equal(report.totals["section lost"], 1);
  assert.equal(report.totals.lost, 1);
  assert.equal(report.rows.length, 2);
  assert.equal(report.omitted, 4);
});

test("a transfer respects the announced byte cap and replays from its own declared originals", () => {
  const { raw, records, seal, size } = sealedCopy();
  assert.deepEqual(bundle(records, raw, seal, size - 1), { ready: false, reason: "transfer cap too small", bytes: size });
  const shipping = bundle(records, raw, seal, size);
  assert.equal(shipping.ready, true);
  if (!shipping.ready) throw new Error("cannot form complete transfer");
  const received = {
    receipt: shipping.receipt,
    bytes: shipping.bytes,
    parts: shipping.parts.map(x => ({ spool: x.spool, payload: x.bytes.toString("base64") })),
  };
  assert.deepEqual(receive(received), { ok: true });
  assert.match(receive({ ...received, parts: received.parts.slice(1) }).reason!, /missing originals/);
  assert.match(receive({ ...received, bytes: received.bytes + 1 }).reason!, /incorrect transfer volume/);
  const repeated = [received.parts[0], received.parts[0], received.parts[2]];
  assert.match(receive({ ...received, parts: repeated }).reason!, /duplicate or unexpected/);
});

test("a receiver reservation shares common originals and obeys both independently configured budgets", () => {
  const a = sample("SILK-1");
  const b = sample("SILK-2");
  const raw = [
    spool(1, 1, [...a.pattern, ...b.pattern]),
    spool(2, 2, [...a.workshop, ...b.workshop]),
    spool(3, 1, [...a.transfer, ...b.transfer]),
  ];
  const archive = catalogue(raw);
  const size = raw.reduce((sum, part) => sum + part.length, 0);
  const both = ["SILK-1", "SILK-2"].map(run => ({ run, receiver: "ARCHIVE", maxBytes: size }));
  const packed = planDispatch(archive, raw, both, size);
  assert.equal(packed.allocated, size);
  assert.equal(packed.available, 0);
  assert.deepEqual(packed.groups, [{ receiver: "ARCHIVE", transportBytes: size,
    replayable: true, originals: [1, 2, 3] }]);
  assert.deepEqual(packed.entries.map(row => row.state), ["reserved", "reserved"]);
  const second = packed.entries[1];
  if (second.state !== "reserved") throw new Error("common material was counted twice");
  assert.equal(second.bytes, 0);
  const insufficient = planDispatch(archive, raw, [both[0], { ...both[1], maxBytes: size - 1 }], size);
  assert.deepEqual(insufficient.entries.map(row => row.state), ["reserved", "deferred"]);
  assert.throws(() => planDispatch(archive, raw, [both[0], both[0]], size), /appears twice/);
});

test("dispatch rejects wrong recipient or unfinished work without consuming budget", () => {
  const { raw, records, size } = sealedCopy();
  const result = planDispatch(records, raw, [
    { run: "SILK-1", receiver: "OTHER", maxBytes: size },
    { run: "UNKNOWN", receiver: "ARCHIVE", maxBytes: size },
  ], size);
  assert.equal(result.allocated, 0);
  assert.equal(result.available, size);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.entries, [
    { run: "SILK-1", receiver: "OTHER", state: "deferred", reasons: ["named receiver does not match the custody transfer"] },
    { run: "UNKNOWN", receiver: "ARCHIVE", state: "deferred", reasons: ["pattern unavailable", "palette unavailable"] },
  ]);
});

test("the file interface replays a saved result and never overwrites an existing certificate", async () => {
  const base = await mkdtemp(join(tmpdir(), "loom-desk-"));
  try {
    const { raw, seal } = sealedCopy();
    const paths = raw.map((_, index) => join(base, "source-" + index));
    await Promise.all(paths.map((file, index) => writeFile(file, raw[index])));
    const result = join(base, "receipt.json");
    await command(["save", "SILK-1", result, ...paths]);
    const stored = JSON.parse(await readFile(result, "utf8"));
    assert.deepEqual(stored, seal);
    assert.deepEqual(await command(["verify", result, ...paths]), { ok: true });
    await assert.rejects(command(["save", "SILK-1", result, ...paths]), { code: "EEXIST" });
    assert.deepEqual(JSON.parse(await readFile(result, "utf8")), stored);
    assert.equal((await assets(paths)).input.spools.size, 3);
    assert.deepEqual(await read(paths[0], raw[0].length), raw[0]);
    await assert.rejects(read(paths[0], raw[0].length - 1), /size exceeds/);
    const folder = join(base, "archive");
    await mkdir(folder);
    await assert.rejects(read(folder, 100), /file type or size/);
    await assert.rejects(assets([]), /supply one to thirty-two/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("a local archive size approval is independent of input order and duplicate copies", () => {
  const { raw, records, seal } = sealedCopy();
  const reordered = catalogue([raw[2], raw[0], raw[2], raw[1]]);
  assert.deepEqual(certify(reordered, "SILK-1"), seal);
  assert.equal(reordered.copies.get(3), 1);
  assert.equal(records.copies.get(3), 0);
  assert.deepEqual(verify(reordered, seal), { ok: true });
});

test("the same spool cannot be billed once across two distinct recipients", () => {
  const a = sample("SILK-1");
  const b = sample("SILK-2", { receiver: "LIBRARY" });
  const raw = [
    spool(1, 1, [...a.pattern, ...b.pattern]),
    spool(2, 2, [...a.workshop, ...b.workshop]),
    spool(3, 1, [...a.transfer, ...b.transfer]),
  ];
  const archive = catalogue(raw);
  const size = raw.reduce((sum, part) => sum + part.length, 0);
  const requests = [
    { run: "SILK-1", receiver: "ARCHIVE", maxBytes: size },
    { run: "SILK-2", receiver: "LIBRARY", maxBytes: size },
  ];
  assert.deepEqual(planDispatch(archive, raw, requests, size).entries.map(row => row.state), ["reserved", "deferred"]);
  const both = planDispatch(archive, raw, requests, size * 2);
  assert.equal(both.allocated, size * 2);
  assert.deepEqual(both.groups.map(x => [x.receiver, x.replayable]), [["ARCHIVE", true], ["LIBRARY", true]]);
});

test("unlinked and damaged sources do not become part of the exported receipt", () => {
  const { raw, seal, size } = sealedCopy();
  const outside = spool(17, 1, sample("OTHER").pattern);
  const extra = [...raw, outside, Buffer.from("ordinary truncated stock label")];
  const archive = catalogue(extra);
  const result = bundle(archive, extra, seal, size);
  assert.equal(result.ready, true);
  if (!result.ready) throw new Error("unrelated material blocked export");
  assert.deepEqual(result.parts.map(x => x.spool), [1, 2, 3]);
  assert.equal(archive.rejected.length, 1);
  assert.equal(result.bytes, size);
});

test("unsupported digest format remains distinguishable from missing physical evidence", () => {
  const { raw, seal } = sealedCopy();
  const malformed = { ...seal, checksum: "UNKNOWN" };
  assert.deepEqual(verify(catalogue(raw), malformed), { ok: false, reason: "invalid evidence checksum" });
  assert.deepEqual(verify(catalogue(raw.slice(0, 2)), seal),
    { ok: false, reason: "missing or changed originals", targets: [3] });
});
