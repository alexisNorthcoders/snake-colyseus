/**
 * The campaign's boards, in `boards/<id>.txt`: one character a cell, a line a
 * row, as many rows as a row has cells.
 *
 * - `.` is floor and `#` a wall
 * - a digit is a well, and its twin is the other cell with that digit
 * - `<`, `>`, `^` and `v` are starting places, facing that way. They're dealt
 *   out in reading order: the game's bots first, then the player
 *
 * To add one, add its file and name it in a game. `test/CampaignBoards_test.ts`
 * says what makes a board fair. The build copies the folder along.
 */
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

import type { Cell, Direction, GameMap } from "../engine";

const DIR = join(__dirname, "boards");

const facing: Record<string, Direction> = { "<": "l", ">": "r", "^": "u", "v": "d" };

/** The map drawn in `text`. Throws, saying where, on anything it can't read. */
export function readBoard(id: string, text: string): GameMap {
  const rows = text.trimEnd().split("\n");
  const size = rows.length;
  const map: GameMap = { id, size, walls: [], wells: [], starts: [] };
  const ends = new Map<string, Cell[]>();
  rows.forEach((row, y) => {
    if (row.length !== size) throw new Error(`Board ${id}: row ${y} has ${row.length} cells, not ${size}`);
    [...row].forEach((char, x) => {
      if (char === "#") map.walls.push({ x, y });
      else if (char in facing) map.starts.push({ x, y, direction: facing[char] });
      else if (/\d/.test(char)) ends.set(char, [...(ends.get(char) ?? []), { x, y }]);
      else if (char !== ".") throw new Error(`Board ${id}: "${char}" at ${x},${y}`);
    });
  });
  [...ends.keys()].sort().forEach((digit) => {
    const pair = ends.get(digit)!;
    if (pair.length !== 2) throw new Error(`Board ${id}: well ${digit} has ${pair.length} ends, not 2`);
    map.wells.push([pair[0], pair[1]]);
  });
  return map;
}

/** Every board, by id. */
export const boards = new Map<string, GameMap>(readdirSync(DIR)
  .filter((file) => file.endsWith(".txt"))
  .sort()
  .map((file) => file.slice(0, -".txt".length))
  .map((id) => [id, readBoard(id, readFileSync(join(DIR, `${id}.txt`), "utf8"))]));
