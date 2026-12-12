import { inspectRun } from "../review/permit.js";
import { ceiling, int } from "../weft/index-cells.js";
import { catalogue, disputeList, records } from "./catalogue.js";
import { decodeSpool } from "../weft/spool.js";

type RecoveryIdentity =
  | { state: "matches"; sections: number[] }
  | { state: "different"; sections: number[] }
  | { state: "absent"; sections: number[] };

function compareSections(previous: ReturnType<typeof decodeSpool>, incoming: ReturnType<typeof decodeSpool>): RecoveryIdentity {
  const incomingBySection = new Map(incoming.items.map(section => [section.origin.section, section]));
  const changed = [];
  const lost = [];
  for (const part of previous.items) {
    const section = part.origin.section;
    const recovered = incomingBySection.get(section);
    if (!recovered) {
      lost.push(section);
    } else if (JSON.stringify(part.data) !== JSON.stringify(recovered.data)) {
      changed.push(section);
    }
  }
  if (changed.length) {
    return { state: "different", sections: changed };
  }
  if (lost.length) {
    return { state: "absent", sections: lost };
  }
  return { state: "matches", sections: previous.items.map(part => part.origin.section) };
}

function identify(original: Buffer) {
  try {
    return decodeSpool(original);
  } catch (error) {
    if (!(error instanceof RangeError)) {
      throw error;
    }
    return null;
  }
}

// The restored spool takes the place of every existing file carrying its
// number, whatever order those files arrived in.  Independent spools keep
// their own physical credentials.
function replaceBounded(originals: readonly Buffer[], incoming: Buffer, id: number) {
  const others = originals.filter(original => identify(original)?.id !== id);
  return catalogue(others.concat(incoming));
}

export function assessRecovery(originals: readonly Buffer[], incoming: Buffer, limit: number) {
  int(limit, 1, 200, "recovery row limit");
  const before = catalogue(originals);
  const candidate = decodeSpool(incoming);
  const previous = before.spools.get(candidate.id);
  if (!previous) {
    return { accepted: false as const, reason: "no independently identified spool to replace", spool: candidate.id };
  }
  if (!previous.failures.length) {
    return { accepted: false as const, reason: "stored spool has no missing sections", spool: candidate.id };
  }
  if (candidate.failures.length) {
    return { accepted: false as const, reason: "candidate has unreadable sections", spool: candidate.id, faults: candidate.failures };
  }
  const intact = compareSections(previous, candidate);
  if (intact.state !== "matches") {
    return { accepted: false as const, reason: "candidate does not preserve observed material", spool: candidate.id, intact };
  }
  const after = replaceBounded(originals, incoming, candidate.id);
  const runs = Array.from(new Set(candidate.items.map(row => row.data.run))).sort();
  const changes = runs.map(run => {
    const previousReview = inspectRun(before, run);
    const newReview = inspectRun(after, run);
    const introducedDisputes = disputeList(after, run).filter(dispute => !before.disputed.has(dispute.id));
    return {
      run,
      before: previousReview.state,
      after: newReview.state,
      introducedDisputes,
      handoffSources: records(after, run, "delivery").flatMap(row => row.origins),
      issues: newReview.issues,
    };
  });
  const unsafe = changes.some(change => change.introducedDisputes.length > 0
    || (change.before === "ready" && change.after !== "ready"));
  const visible = changes.slice(0, limit);
  return {
    accepted: !unsafe,
    spool: candidate.id,
    layout: candidate.layout,
    recovered: candidate.items.map(part => part.origin.section).filter(section => !intact.sections.includes(section)),
    issuesBefore: previous.failures,
    observedBytes: int(incoming.length, 1, ceiling.tape, "replacement bytes"),
    changes: visible,
    omitted: changes.length - visible.length,
  };
}
