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

interface Reservation { run: string; receiver: string; parts: { spool: number; bytes: Buffer }[]; certificate: { checksum: string } }

// Planning treats each receiver as one handover: every receiver's transfer
// carries its own copy of the originals it cites, and the capacity is billed
// for each handover.  Within a receiver the runs are ordered by label, and
// receivers by label, so the plan is identical under every request
// permutation instead of depending on which request happened to arrive first.
export function planDispatch(input: Records, raw: Buffer[], requests: unknown, capacity: number) {
  int(capacity, 1, ceiling.input, "dispatch capacity");
  const validated = validate(requests);
  const refused = new Map<string, string[]>();
  const reservations = new Map<string, Reservation>();
  for (const request of validated) {
    const report = inspectRun(input, request.run);
    if (report.state !== "ready") {
      refused.set(request.run, report.issues);
      continue;
    }
    if (!report.handoff.valid || report.handoff.receiver !== request.receiver) {
      refused.set(request.run, ["named receiver does not match the custody transfer"]);
      continue;
    }
    const certificate = certify(input, request.run);
    if (!certificate) {
      refused.set(request.run, ["the sample cannot be independently certified"]);
      continue;
    }
    const transfer = bundle(input, raw, certificate, request.maxBytes);
    if (!transfer.ready) {
      refused.set(request.run, [transfer.reason]);
      continue;
    }
    reservations.set(request.run, { run: request.run, receiver: request.receiver, parts: transfer.parts, certificate });
  }
  const byReceiver = new Map<string, Reservation[]>();
  for (const reservation of reservations.values()) {
    const list = byReceiver.get(reservation.receiver) ?? [];
    list.push(reservation);
    byReceiver.set(reservation.receiver, list);
  }
  for (const list of byReceiver.values()) {
    list.sort((a, b) => a.run.localeCompare(b.run, "en"));
  }
  const planned = new Map<string, { receiver: string; spools: number[]; bytes: number; checksum: string }>();
  const groups: { receiver: string; originals: Map<number, Buffer>; certificates: unknown[] }[] = [];
  let allocated = 0;
  for (const receiver of Array.from(byReceiver.keys()).sort()) {
    const group = { receiver, originals: new Map<number, Buffer>(), certificates: [] as unknown[] };
    const reservationsHere = byReceiver.get(receiver)!;
    const staging = new Map<number, Buffer>();
    const shares = reservationsHere.map(reservation => {
      const unique = reservation.parts.filter(part => !staging.has(part.spool));
      for (const part of unique) {
        staging.set(part.spool, part.bytes);
      }
      return { reservation, bytes: unique.reduce((sum, part) => sum + part.bytes.length, 0) };
    });
    const required = Array.from(staging.values()).reduce((sum, value) => sum + value.length, 0);
    if (required > capacity - allocated) {
      for (const reservation of reservationsHere) {
        refused.set(reservation.run, ["remaining dispatch capacity is too small"]);
      }
      continue;
    }
    allocated += required;
    for (const [id, bytes] of staging) {
      group.originals.set(id, bytes);
    }
    for (const share of shares) {
      group.certificates.push(share.reservation.certificate);
      planned.set(share.reservation.run, { receiver, spools: share.reservation.parts.map(part => part.spool),
        bytes: share.bytes, checksum: share.reservation.certificate.checksum });
    }
    groups.push(group);
  }
  const entries: Entry[] = validated.map(request => {
    const refusal = refused.get(request.run);
    if (refusal) {
      return { run: request.run, receiver: request.receiver, state: "deferred" as const, reasons: refusal };
    }
    const reservation = planned.get(request.run)!;
    return { run: request.run, receiver: request.receiver, state: "reserved" as const,
      spools: reservation.spools, bytes: reservation.bytes, certificate: reservation.checksum };
  });
  return {
    capacity,
    allocated,
    available: capacity - allocated,
    entries,
    groups: groups.map(group => ({
      receiver: group.receiver,
      transportBytes: Array.from(group.originals.values()).reduce((bytes, value) => bytes + value.length, 0),
      replayable: group.certificates.every(certificate => verify(catalogue(Array.from(group.originals.values())), certificate).ok),
      originals: Array.from(group.originals.keys()).sort((a, b) => a - b),
    })),
  };
}
