import { type DBSchema, openDB } from "idb";
import type { Board, Summary, Vote } from "./domain.ts";

// IndexedDB 형식에 속하는 묶음 크기이며 화면 페이지 크기와 독립적이다.
const votesPerBlock = 50;

export type Version = { key: string; revision: number };
export type Metadata = Version & { title: string; count: number; updated: number };
export type Entry = { metadata: Metadata; board: Board; baseline: Summary[]; history: Vote[] };
interface Database extends DBSchema {
  library: { key: string; value: Metadata };
  boards: { key: string; value: Board };
  baselines: { key: string; value: Summary[] };
  votes: { key: [string, number]; value: string };
}
const database = openDB<Database>("ranker-local", 1, {
  upgrade(db) {
    db.createObjectStore("library");
    db.createObjectStore("boards");
    db.createObjectStore("baselines");
    db.createObjectStore("votes");
  },
});
const range = (key: string) => IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]);
export async function list() {
  return (await (await database).getAll("library")).sort((a, b) => b.updated - a.updated);
}

const conflict = "다른 탭에서 변경했습니다. 새로고침 후 다시 시도해 주세요.";
export async function verifyRevision({ key, revision }: Version) {
  if ((await (await database).get("library", key))?.revision !== revision) throw Error(conflict);
}

export async function read(key: string): Promise<Entry> {
  const tx = (await database).transaction(["library", "boards", "baselines", "votes"]);
  const [metadata, board, baseline, pages] = await Promise.all([
    tx.objectStore("library").get(key),
    tx.objectStore("boards").get(key),
    tx.objectStore("baselines").get(key),
    tx.objectStore("votes").getAll(range(key)),
    tx.done,
  ]);
  const history = pages.flatMap((page) => JSON.parse(page) as Vote[]);
  if (!metadata || !board || !baseline || metadata.count !== history.length)
    throw Error("이 브라우저에 랭킹이 없거나 내역을 읽을 수 없습니다.");
  return { metadata, board, baseline, history };
}

export async function remove({ key, revision }: Version) {
  const tx = (await database).transaction(["library", "boards", "baselines", "votes"], "readwrite", {
    durability: "strict",
  });
  const library = tx.objectStore("library");
  if ((await library.get(key))?.revision !== revision) throw Error(conflict);
  await Promise.all([
    library.delete(key),
    tx.objectStore("boards").delete(key),
    tx.objectStore("baselines").delete(key),
    tx.objectStore("votes").delete(range(key)),
    tx.done,
  ]);
}

export type Change = "create" | "edit" | "vote" | "undo" | "clear";
export async function save(entry: Entry, change: Change) {
  const { metadata, board, baseline, history } = entry;
  const { key, revision } = metadata;
  const tx = (await database).transaction(["library", "boards", "baselines", "votes"], "readwrite", {
    durability: "strict",
  });
  const library = tx.objectStore("library"),
    boards = tx.objectStore("boards");
  const baselines = tx.objectStore("baselines"),
    votes = tx.objectStore("votes");
  try {
    const current = await library.get(key);
    if (change === "create" ? !!current : current?.revision !== revision - 1) throw Error(conflict);
    const writes: Promise<unknown>[] = [];
    writes.push(library.put(metadata, key));
    if (change === "create" || change === "edit") writes.push(boards.put(board, key));
    if (change === "create" || change === "edit" || change === "clear")
      writes.push(baselines.put(baseline, key));
    // 중첩 객체 수에 비례하는 구조화 복제 비용을 피하고 마지막 묶음만 갱신한다.
    const writePage = (at: number) => {
      const page = history.slice(at, at + votesPerBlock);
      writes.push(votes.put(JSON.stringify(page), [key, at]));
    };
    if (change === "create") {
      for (let at = 0; at < history.length; at += votesPerBlock) writePage(at);
    }
    if (change === "vote" || change === "undo") {
      const index = history.length - Number(change === "vote");
      if (change === "undo" && index % votesPerBlock === 0) writes.push(votes.delete([key, index]));
      else writePage(index - (index % votesPerBlock));
    }
    if (change === "clear") writes.push(votes.delete(range(key)));
    await Promise.all([...writes, tx.done]);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* 이미 종료된 트랜잭션 */
    }
    await tx.done.catch(() => {});
    throw error;
  }
}
