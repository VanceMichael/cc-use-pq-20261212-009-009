import assert from "node:assert/strict";
import { test } from "node:test";
import { sample } from "../examples/sample.js";
import { ceiling, compressCells, expandCells, expandDirect, int, key } from "../src/weft/index-cells.js";
import { identity, packRecord, unpackRecord, type Data, type Tile } from "../src/weft/contracts.js";
import { decodeSpool, sha, spool } from "../src/weft/spool.js";
import { delta, inspectSection, saveOtherLayout } from "../src/weft/revisions.js";

test("compact swatches preserve color ordering across byte boundaries", () => {
  const input = [0, 4, 2, 1, 3, 4, 1, 0, 3];
  const bytes = compressCells(input, 5);
  assert.equal(bytes.length, 4);
  assert.deepEqual(Array.from(expandCells(bytes, input.length, 5)), input);
  assert.equal(bytes.at(-1)! & 0x1f, 0);
});

test("a compact field can store the maximum supported pattern geometry", () => {
  const input = Array.from({ length: ceiling.cloth }, (_, index) => (index * 3) % 11);
  const bytes = compressCells(input, 11);
  const decoded = expandCells(bytes, input.length, 11);
  assert.equal(bytes.length, 48000);
  assert.equal(decoded.length, ceiling.cloth);
  assert.deepEqual(Array.from(decoded), input);
});

test("decoded direct-layout arrays can outlive the input buffer", () => {
  const packed = Buffer.from([0, 2, 1]);
  const decoded = expandDirect(packed, 3, 3);
  packed.fill(0);
  assert.deepEqual(Array.from(decoded), [0, 2, 1]);
});

test("bad direct samples report a useful shape or palette error", () => {
  assert.throws(() => expandDirect(Buffer.from([0, 1]), 3, 2), /wrong direct cell count/);
  assert.throws(() => expandDirect(Buffer.from([0, 4, 1]), 3, 2), /unknown direct cell color/);
  assert.throws(() => expandDirect(Buffer.alloc(0), 1, 1), /palette size/);
});

test("incomplete bytes and invalid tail padding stay distinct", () => {
  const cellData = compressCells([2, 1, 0], 3);
  assert.throws(() => expandCells(cellData.subarray(0, 0), 3, 3), /wrong packed cell count/);
  const changed = Buffer.from(cellData);
  changed[0] |= 1;
  assert.throws(() => expandCells(changed, 3, 3), /nonzero unused cell bits/);
  assert.throws(() => compressCells([3], 3), /palette reference/);
});

test("shared validation keeps run text canonical and counts integral", () => {
  assert.equal(key("ARCHIVE-324"), "ARCHIVE-324");
  assert.equal(int(0, 0, 10, "row index"), 0);
  assert.equal(int(10, 0, 10, "row index"), 10);
  for (const rejected of ["archive", "SWATCH/ARCHIVE", " SWATCH", "C".repeat(29), 3]) {
    assert.throws(() => key(rejected), /invalid inventory code/);
  }
  for (const rejected of [NaN, Infinity, 1.5, -1, 11, "1"]) {
    assert.throws(() => int(rejected, 0, 10, "row index"), /invalid row index/);
  }
});

test("both layouts preserve every typed record and its semantic identity", () => {
  const src = sample();
  const records = [...src.pattern, ...src.workshop, ...src.transfer];
  for (const layout of [1, 2] as const) {
    for (const row of records) {
      const packed = packRecord(row, layout);
      const recovered = unpackRecord(packed.category, packed.data, layout);
      assert.deepEqual(recovered, row);
      assert.equal(identity(recovered), identity(row));
    }
  }
});

test("type-specific schema catches a missing independent custodian", () => {
  const delivery: Data = { type: "delivery", run: "CHECK", handedFrom: "WORKSHOP", receivedBy: "WORKSHOP", catalogue: "SHOW" };
  assert.throws(() => packRecord(delivery, 1), /independent receiver required/);
  assert.throws(() => unpackRecord(5, Buffer.from('{"run":"CHECK"}'), 1), /material record fields differ/);
  assert.throws(() => unpackRecord(2, Buffer.from([195]), 1), TypeError);
  assert.throws(() => unpackRecord(0, Buffer.alloc(0), 1), /unknown record category/);
});

test("tiles enforce coordinates before packing rather than inventing missing cells", () => {
  const value = sample().pattern[1] as Tile;
  assert.throws(() => packRecord({ ...value, indices: value.indices.slice(1) }, 2), /correct index count/);
  assert.throws(() => packRecord({ ...value, y: 399 }, 2), /tile height/);
  assert.throws(() => packRecord({ ...value, width: 501 }, 2), /tile width/);
  assert.equal(identity(value), "SILK-1/tile/master/0");
  assert.equal(identity({ ...value, stage: "swatch" }), "SILK-1/tile/swatch/0");
});

test("distinct bytes and layout geometry are tied to original physical offsets", () => {
  const docs = sample().workshop;
  const raw = spool(37, 2, docs);
  const decoded = decodeSpool(raw);
  assert.equal(decoded.layout, 2);
  assert.equal(decoded.id, 37);
  assert.equal(decoded.fingerprint, sha(raw));
  assert.deepEqual(decoded.failures, []);
  for (const [index, part] of decoded.items.entries()) {
    const { offset, bytes, section, digest } = part.origin;
    assert.equal(section, index + 1);
    assert.equal(digest, sha(raw.subarray(offset, offset + bytes)));
    assert.deepEqual(part.data, docs[index]);
  }
});

test("a truncated final section leaves earlier independent sections readable", () => {
  const raw = spool(42, 2, sample().workshop);
  const shorten = raw.subarray(0, raw.length - 1);
  const decoded = decodeSpool(shorten);
  assert.deepEqual(decoded.items.map(part => part.data.type), ["palette", "tile"]);
  assert.equal(decoded.failures.length, 1);
  assert.equal(decoded.failures[0].section, 3);
  assert.match(decoded.failures[0].reason, /physical range/);
  assert.equal(inspectSection(shorten, 1).found, true);
  const missing = inspectSection(shorten, 3);
  assert.equal(missing.found, false);
  if (missing.found) throw new Error("truncated section appeared complete");
  assert.equal(missing.errors[0].start, decoded.failures[0].start);
});

test("failure to read the outer directory rejects the spool as a whole", () => {
  const raw = spool(5, 1, sample().pattern);
  assert.throws(() => decodeSpool(raw.subarray(0, 8)), /spool length/);
  assert.throws(() => decodeSpool(raw.subarray(0, 60)), /directory outside physical bounds/);
  const name = Buffer.from(raw);
  name[0] = 0;
  assert.throws(() => decodeSpool(name), /unrecognized spool/);
  const directory = Buffer.from(raw);
  directory[56] ^= 1;
  assert.throws(() => decodeSpool(directory), /directory digest changed/);
});

test("a locally damaged payload retains the untouched section and cannot be converted", () => {
  const docs = sample().pattern;
  const raw = spool(6, 1, docs);
  const { offset } = decodeSpool(raw).items[1].origin;
  raw[offset + 1] ^= 1;
  assert.deepEqual(decodeSpool(raw).items.map(item => item.data), docs.slice(0, 1));
  assert.equal(inspectSection(raw, 2).found, false);
  const revised = saveOtherLayout(raw, 2);
  assert.equal(revised.converted, false);
  if (revised.converted) throw new Error("damaged material was converted");
  assert.equal(revised.faults[0].section, 2);
  assert.match(revised.faults[0].reason, /payload digest/);
});

test("layout conversion preserves logical content while the revision view records physical differences", () => {
  const raw = spool(16, 1, sample().workshop);
  const alt = saveOtherLayout(raw, 2);
  assert.equal(alt.converted, true);
  if (!alt.converted) throw new Error("could not convert clean spool");
  assert.notEqual(alt.from, alt.through);
  assert.equal(alt.now, 2);
  const report = delta(raw, alt.bytes, 1);
  assert.equal(report.paired, true);
  if (!report.paired) throw new Error("could not pair same spool");
  assert.equal(report.statuses.content, 0);
  assert.equal(report.statuses.positions, 2);
  assert.equal(report.items.length, 1);
  assert.equal(report.omitted, 1);
});

test("revision keeps added and lost sections separate from changes in content", () => {
  const f = sample();
  const raw = spool(11, 1, [...f.pattern, ...f.workshop]);
  const fewer = spool(11, 1, [...f.pattern, ...sample("SILK-1", { missing: true }).workshop]);
  const less = delta(raw, fewer, 10);
  const more = delta(fewer, raw, 10);
  assert.equal(less.paired, true);
  assert.equal(more.paired, true);
  if (!less.paired || !more.paired) throw new Error("same spool was rejected");
  assert.equal(less.statuses.missing, 1);
  assert.equal(more.statuses.added, 1);
  assert.equal(more.items.find(item => item.status === "added")?.section, 5);
  assert.deepEqual(delta(raw, spool(12, 1, f.pattern), 10), { paired: false, reason: "different spool id" });
});
