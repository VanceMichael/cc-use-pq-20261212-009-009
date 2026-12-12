import { catalogue, type Records } from "../custodians/catalogue.js";
import { inspectRun } from "../review/permit.js";
import { ceiling, int, key } from "../weft/index-cells.js";
import { bundle } from "./bundle.js";
import { certify, verify } from "./proofs.js";

export type DispatchRequest = {
  run: string;
  receiver: string;
  maxBytes: number;
};

type Entry =
  | { run: string; receiver: string; state: "deferred"; reasons: string[] }
  | { run: string; receiver: string; state: "reserved"; spools: number[]; bytes: number; certificate: string };

function validate(raw: unknown): DispatchRequest[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 200) {
    throw new RangeError("expected one to two hundred dispatch requests");
  }
  const seen = new Set<string>();
  return raw.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 3) {
      throw new RangeError("expected a run, receiver and byte allowance");
    }
    const run = key(item.run);
    const receiver = key(item.receiver);
    const maxBytes = int(item.maxBytes, 1, ceiling.input, "request byte allowance");
    if (seen.has(run)) {
      throw new RangeError("the same run appears twice in the dispatch list");
    }
    seen.add(run);
    return { run, receiver, maxBytes };
  });
}

function defer(request: DispatchRequest, reasons: string[]): Entry {
  return { run: request.run, receiver: request.receiver, state: "deferred", reasons };
}

export function planDispatch(input: Records, raw: Buffer[], requests: unknown, capacity: number) {
  int(capacity, 1, ceiling.input, "dispatch capacity");
  const entries: Entry[] = [];
  const groups = new Map<string, { originals: Map<number, Buffer>; certificates: unknown[] }>();
  let allocated = 0;
  for (const request of validate(requests)) {
    const report = inspectRun(input, request.run);
    if (report.state !== "ready") {
      entries.push(defer(request, report.issues));
      continue;
    }
    if (!report.handoff.valid || report.handoff.receiver !== request.receiver) {
      entries.push(defer(request, ["named receiver does not match the custody transfer"]));
      continue;
    }
    const certificate = certify(input, request.run);
    if (!certificate) {
      entries.push(defer(request, ["the sample cannot be independently certified"]));
      continue;
    }
    const transfer = bundle(input, raw, certificate, request.maxBytes);
    if (!transfer.ready) {
      entries.push(defer(request, [transfer.reason]));
      continue;
    }
    const group = groups.get(request.receiver) ?? { originals: new Map<number, Buffer>(), certificates: [] };
    const unique = transfer.parts.filter(part => !group.originals.has(part.spool));
    const required = unique.reduce((bytes, part) => bytes + part.bytes.length, 0);
    if (required > capacity - allocated) {
      entries.push(defer(request, ["remaining dispatch capacity is too small"]));
      continue;
    }
    for (const part of unique) {
      group.originals.set(part.spool, part.bytes);
    }
    group.certificates.push(certificate);
    groups.set(request.receiver, group);
    allocated += required;
    entries.push({ run: request.run, receiver: request.receiver, state: "reserved",
      spools: transfer.parts.map(part => part.spool), bytes: required, certificate: certificate.checksum });
  }
  return {
    capacity,
    allocated,
    available: capacity - allocated,
    entries,
    groups: Array.from(groups, ([receiver, group]) => {
      const replay = catalogue(Array.from(group.originals.values()));
      return {
        receiver,
        transportBytes: Array.from(group.originals.values()).reduce((bytes, value) => bytes + value.length, 0),
        replayable: group.certificates.every(certificate => verify(replay, certificate).ok),
        originals: Array.from(group.originals.keys()).sort((a, b) => a - b),
      };
    }),
  };
}
