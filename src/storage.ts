import { type DBSchema, openDB, type StoreNames } from "idb";
import type { Board, Summary } from "./domain.ts";

import { VoteLog, votesPerBlock } from "./history.ts";

export type Version = { key: string; revision: number };
export type Metadata = Version & { title: string; count: number; updated: number };
export type Entry = { metadata: Metadata; board: Board; baseline: Summary[]; history: VoteLog };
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
  const history = new VoteLog(pages);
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
  const stores: StoreNames<Database>[] = ["library"];
  if (change === "create" || change === "edit") stores.push("boards");
  if (change === "create" || change === "edit" || change === "clear") stores.push("baselines");
  if (change !== "edit") stores.push("votes");
  const tx = (await database).transaction(stores, "readwrite", { durability: "strict" });
  const library = tx.objectStore("library");
  try {
    const current = await library.get(key);
    if (change === "create" ? !!current : current?.revision !== revision - 1) throw Error(conflict);
    const writes: Promise<unknown>[] = [tx.done, library.put(metadata, key)];
    if (stores.includes("boards")) writes.push(tx.objectStore("boards").put(board, key));
    if (stores.includes("baselines")) writes.push(tx.objectStore("baselines").put(baseline, key));
    if (stores.includes("votes")) {
      const votes = tx.objectStore("votes");
      if (change === "clear") writes.push(votes.delete(range(key)));
      else if (change === "undo" && history.length % votesPerBlock === 0) {
        writes.push(votes.delete([key, history.length]));
      } else {
        // 가져오기는 모든 블록을 쓰고 투표·취소는 마지막 블록만 쓴다.
        const first = change === "create" ? 0 : history.blocks.length - 1;
        for (let i = first; i < history.blocks.length; i++)
          writes.push(votes.put(history.blocks[i], [key, i * votesPerBlock]));
      }
    }
    await Promise.all(writes);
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
