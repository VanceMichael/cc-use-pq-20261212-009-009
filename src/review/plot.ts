import { records, unique, type Records, type Tagged } from "../custodians/catalogue.js";
import type { Palette, Pattern, Tile } from "../weft/contracts.js";
import type { Evidence } from "../weft/spool.js";

type Line = { row: number; code: "missing" | "overlap" | "accepted"; indexes: number[]; sources: Evidence[] };

function combine(items: Tagged<Tile>[], pattern: Pattern, palette: Palette, stage: Tile["stage"]) {
  const output: Line[] = Array.from({ length: pattern.height }, (_, row) => ({
    row, code: "missing", indexes: [], sources: [],
  }));
  const issues = [];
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
    for (let cursor = tile.y; cursor < tile.y + tile.rows; cursor++) {
      const line = output[cursor];
      line.sources.push(...item.origins);
      if (line.code !== "missing") {
        line.code = "overlap";
        line.indexes = [];
      } else {
        line.code = "accepted";
        const start = (cursor - tile.y) * pattern.width;
        line.indexes = tile.indices.slice(start, start + pattern.width);
      }
    }
  }
  for (const line of output) {
    line.sources = unique(line.sources);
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
  const tiles = records(collection, pattern.run, "tile");
  const expected = combine(tiles, pattern, palette, "master");
  const material = combine(tiles, pattern, palette, "swatch");
  const compared = [];
  const mismatches: Mismatch[] = [];
  let total = 0;
  const skipped = [];
  for (const before of expected.lines) {
    const after = material.lines[before.row];
    if (before.code !== "accepted" || after.code !== "accepted") {
      skipped.push({ row: after.row, master: before.code, swatch: after.code });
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
  return { compared, skipped, total, mismatches, issues: [...expected.issues, ...material.issues],
    evidence: unique([...expected.lines, ...material.lines].flatMap(x => x.sources)) };
}
