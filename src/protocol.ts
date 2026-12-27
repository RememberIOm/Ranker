import type { Action, Board, Vote } from "./domain.ts";
import type { Result, Row } from "./rank.ts";
import type { Metadata, Version } from "./storage.ts";

export type Snapshot = Version & {
  board: Board;
  result: Result;
  count: number;
  last?: Vote;
  accumulated: boolean;
};
export type Commands = {
  list: [null, Metadata[]];
  open: [string, Snapshot];
  create: [string, Snapshot];
  preview: [File, { title: string; items: number; votes: number }];
  cancel: [null, null];
  import: [null, Snapshot];
  change: [Version & { action: Action }, Snapshot];
  rematch: [Version & { focus?: number }, Snapshot];
  history: [Version & { page: number }, Vote[]];
  ranking: [Version & { criterion: number }, Row[]];
  intervals: [Version & { criterion: number }, Map<number, number[]>];
  export: [Version, Blob];
  delete: [Version, null];
};
export type Request = {
  [K in keyof Commands]: { id: number; type: K; value: Commands[K][0] };
}[keyof Commands];
export const pageSize = 50;
