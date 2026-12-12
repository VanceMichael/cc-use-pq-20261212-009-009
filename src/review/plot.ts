import { locatedRecords, type Records, type Tagged } from "../custodians/catalogue.js";
import { identity } from "../weft/contracts.js";
import type { Palette, Pattern, Tile } from "../weft/contracts.js";
import type { Evidence } from "../weft/spool.js";

interface Reading { item: Tagged<Tile>; slice: number[] }

type Line = {
  row: number;
  code: "missing" | "overlap" | "accepted";
  indexes: number[];
  sources: Evidence[];
  causes: string[];
  readings: Reading[];
};

function mergeEvidence(list: Evidence[]) {
  return Array.from(new Map(list.map(x => [x.spool + "/" + x.section, x])).values())
    .sort((a, b) => a.spool - b.spool || a.section - b.section);
}

function sliceOf(item: Tagged<Tile>, row: number, width: number) {
  const start = (row - item.data.y) * item.data.width;
  return item.data.indices.slice(start, start + width);
}

function combine(items: Tagged<Tile>[], pattern: Pattern, palette: Palette, stage: Tile["stage"]) {
  const output: Line[] = Array.from({ length: pattern.height }, (_, row) => ({
    row, code: "missing", indexes: [], sources: [], causes: [], readings: [],
  }));
  const issues = [];
  const valid: Tagged<Tile>[] = [];
  for (const item of items) {
    const tile = item.data;
    if (tile.stage !== stage) {
      continue;
    }
    const size = stage === "master" ? pattern.colors.length : palette.colors.length;
    if (tile.width !== pattern.width || tile.y + tile.rows > pattern.height || tile.colors !== size) {
      issues.push({ row: tile.y, code: "tile geometry or palette differs", sources: item.origins });
      continue;
    }
    valid.push(item);
  }
  for (const line of output) {
    const covering = valid.filter(item => item.data.y <= line.row && item.data.y + item.data.rows > line.row);
    for (const item of covering) {
      line.sources.push(...item.origins);
    }
    if (!covering.length) {
      continue;
    }
    line.readings = covering.map(item => ({ item, slice: sliceOf(item, line.row, item.data.width) }));
    const shapes = new Map<string, Reading[]>();
    for (const reading of line.readings) {
      const tag = JSON.stringify(reading.item.data);
      const group = shapes.get(tag) ?? [];
      group.push(reading);
      shapes.set(tag, group);
    }
    if (shapes.size === 1) {
      line.code = "accepted";
      line.indexes = line.readings[0].slice;
      continue;
    }
    // More than one independent segment covers this row.  No reading is
    // discarded for being later, wider or differently ordered: all remain
    // listed with their sources, and the row is reported unresolved with its
    // cause.  Rows outside the overlapping scope are still compared.
    line.code = "overlap";
    line.causes.push("overlapping segments cover this row");
    const slices = new Set(line.readings.map(reading => JSON.stringify(reading.slice)));
    if (slices.size > 1) {
      line.causes.push("readings disagree on the cells of this row");
    } else {
      line.causes.push("readings agree on the cells of this row");
    }
  }
  for (const line of output) {
    line.sources = mergeEvidence(line.sources);
  }
  return { lines: output, issues };
}

export interface Mismatch {
  y: number;
  x: number;
  expected: string;
  actual: string;
}

export function patternPlot(collection: Records, pattern: Pattern, palette: Palette) {
  const tiles = locatedRecords(collection, pattern.run, "tile");
  const expected = combine(tiles, pattern, palette, "master");
  const material = combine(tiles, pattern, palette, "swatch");
  const compared = [];
  const mismatches: Mismatch[] = [];
  let total = 0;
  const skipped = [];
  const unresolved = [];
  for (const before of expected.lines) {
    const after = material.lines[before.row];
    if (before.code !== "accepted" || after.code !== "accepted") {
      skipped.push({ row: after.row, master: before.code, swatch: after.code });
      const causes = Array.from(new Set([...before.causes, ...after.causes]));
      if (causes.length) {
        unresolved.push({ row: after.row, master: before.code, swatch: after.code, causes });
      }
      continue;
    }
    compared.push(before.row);
    for (let i = 0; i < before.indexes.length; i++) {
      total++;
      const choice = pattern.colors[before.indexes[i]];
      const actual = palette.colors[after.indexes[i]];
      if (choice !== actual) {
        mismatches.push({ y: before.row, x: i, expected: choice, actual });
      }
    }
  }
  return { compared, skipped, unresolved, total, mismatches, issues: [...expected.issues, ...material.issues],
    evidence: mergeEvidence([...expected.lines, ...material.lines].flatMap(x => x.sources)) };
}

// Table of every independent reading that touches the coordinate, the cells it
// contributes there, and its physical source.  `adopted` is true only when the
// reading is the sole segment of its stage on this row, so a recipient can
// trace both what was used and what was not.
export function readingTable(collection: Records, run: string, row: number, width?: number) {
  const all = locatedRecords(collection, run, "tile");
  const cells = width ?? (all.length ? all[0].data.width : 0);
  const covering = all.filter(item => item.data.y <= row && item.data.y + item.data.rows > row);
  const slices = new Map(covering.map(item => {
    const start = (row - item.data.y) * item.data.width;
    return [item, JSON.stringify(item.data.indices.slice(start, start + cells))];
  }));
  const segments = new Map<string, Set<string>>();
  for (const [item, slice] of slices) {
    const seen = segments.get(item.data.stage) ?? new Set<string>();
    seen.add(JSON.stringify(item.data));
    segments.set(item.data.stage, seen);
  }
  return covering.map(item => {
    const slice = slices.get(item)!;
    // A reading is adopted when it is the only distinct segment of its stage on
    // this row; a row covered by competing segments is reported unresolved.
    return {
      identity: identity(item.data), stage: item.data.stage, y: item.data.y, rows: item.data.rows,
      width: item.data.width, colors: item.data.colors,
      slice: JSON.parse(slice) as number[],
      adopted: segments.get(item.data.stage)!.size === 1,
      origins: item.origins,
    };
  });
}
