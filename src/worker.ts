import {
  type Action,
  aggregate,
  type Backup,
  bytes,
  createBoard,
  editBoard,
  limits,
  makeVote,
  parseBackup,
  record,
  summarize,
  validateBoard,
} from "./domain.ts";
import { pageSize, type Request, type Snapshot } from "./protocol.ts";
import { analyze, intervals, ranked, resultOf } from "./rank.ts";
import {
  type Change,
  type Entry,
  list,
  read,
  remove,
  save,
  type Version,
  verifyRevision,
} from "./storage.ts";

function seed(meta: Entry["metadata"]) {
  return Number.parseInt(meta.key.slice(0, 8), 16) ^ meta.revision;
}
function restore(entry: Entry, existing?: ReturnType<typeof analyze>) {
  const { metadata, board, baseline, history } = entry;
  const tallies = aggregate(board, baseline, history);
  const analysis = existing ?? analyze(board, tallies, seed(metadata));
  return { entry, tallies, analysis, logBytes: bytes(history), baseBytes: baseSize(entry) };
}
function baseSize({ board, baseline }: Entry) {
  return bytes({ format: "ranker-local-1", board, baseline, history: [] }) - 2;
}
type Session = ReturnType<typeof restore>;
let current: Session | undefined;
let pending: Backup | undefined;

function view(s: Session): Snapshot {
  const { metadata, board, history, baseline } = s.entry;
  return {
    ...metadata,
    board,
    count: history.length,
    result: resultOf(board, s.analysis, history.at(-1)?.items.map((i) => i.id) ?? []),
    last: history.at(-1),
    accumulated: baseline.some((t) => t.rows.length > 0 || t.skipped > 0),
  };
}

async function commit(s: Session, change: Change) {
  if (s.logBytes + s.baseBytes > limits.bytes || s.entry.history.length > limits.events)
    throw Error("저장 한도를 넘었습니다. 백업 후 상세 내역을 비워 주세요.");
  await save(s.entry, change);
  current = s;
  return view(s);
}
function create({ board, history, baseline }: Backup) {
  const metadata = {
    title: board.title,
    key: crypto.randomUUID(),
    revision: 1,
    count: history.length,
    updated: Date.now(),
  };
  return commit(restore({ metadata, board, history, baseline }), "create");
}

function active(v: Version) {
  const meta = current?.entry.metadata;
  if (!current || meta?.key !== v.key || meta.revision !== v.revision)
    throw Error("랭킹을 다시 열어 주세요.");
  return current;
}
async function change(s: Session, action: Action, focus?: number) {
  const { entry, tallies } = s;
  const { metadata, history } = entry;
  const board = editBoard(entry.board, action);
  let kind: Change = "edit";
  // 실패한 변경은 작업 중인 메모리 전체를 폐기하고 마지막 커밋을 다시 읽는다.
  if (action.type === "vote") {
    const vote = makeVote(board, action.ids, action.answers);
    if (!action.ids.every((id, i) => s.analysis.match[i] === id)) throw Error("대결이 바뀌었습니다.");
    record(tallies, vote, 1);
    s.logBytes += bytes(vote) + Number(history.length > 0);
    history.push(vote);
    kind = "vote";
  } else if (action.type === "undo") {
    const vote = history.pop();
    if (!vote) throw Error("취소할 투표가 없습니다.");
    record(tallies, vote, -1);
    s.logBytes -= bytes(vote) + Number(history.length > 0);
    kind = "undo";
  } else if (action.type === "clear") {
    entry.baseline = summarize(tallies);
    history.length = 0;
    s.logBytes = 2;
    kind = "clear";
  } else if (action.type === "settings") {
    entry.baseline = entry.baseline.filter((t) => board.criteria.some((c) => c.id === t.id));
    const refreshed = aggregate(board, [], []);
    for (const [id, tally] of tallies) if (refreshed.has(id)) refreshed.set(id, tally);
    s.tallies = refreshed;
  }
  entry.board = board;
  entry.metadata = {
    ...metadata,
    revision: metadata.revision + 1,
    updated: Date.now(),
    count: history.length,
    title: board.title,
  };
  if (kind === "edit" || kind === "clear") s.baseBytes = baseSize(entry);
  s.analysis = analyze(board, s.tallies, seed(entry.metadata), s.analysis.cache, focus);
  return commit(s, kind);
}

async function run(req: Request) {
  switch (req.type) {
    case "list":
      current = undefined;
      pending = undefined;
      return list();
    case "open":
      current = restore(await read(req.value));
      return view(current);
    case "create":
      return create({
        format: "ranker-local-1",
        board: createBoard(req.value),
        history: [],
        baseline: [],
      });
    case "preview": {
      pending = undefined;
      if (req.value.size > limits.bytes) throw Error("백업 용량 한도를 넘었습니다.");
      const data = parseBackup(await req.value.text());
      pending = data;
      return {
        title: data.board.title,
        items: data.board.items.length,
        criteria: data.board.criteria.length,
        votes: data.history.length,
      };
    }
    case "cancel":
      pending = undefined;
      return null;
    case "import": {
      if (!pending) throw Error("백업 파일을 다시 선택해 주세요.");
      const result = await create(pending);
      pending = undefined;
      return result;
    }
    case "change": {
      const s = active(req.value);
      const original = s.analysis;
      try {
        return await change(s, req.value.action, req.value.focus);
      } catch (error) {
        current = undefined;
        const saved = await read(req.value.key);
        if (saved.metadata.revision === req.value.revision) {
          current = restore(saved, original);
        }
        throw error;
      }
    }
    case "rename": {
      // 목록에서 이름만 바꿀 때는 모델을 적합하지 않는다.
      const entry = await read(req.value.key);
      entry.board = validateBoard({ ...entry.board, title: req.value.title });
      if (baseSize(entry) + bytes(entry.history) > limits.bytes)
        throw Error("백업 용량 한도를 넘었습니다.");
      entry.metadata = {
        ...entry.metadata,
        title: entry.board.title,
        revision: req.value.revision + 1,
        updated: Date.now(),
      };
      await save(entry, "edit");
      return list();
    }
    case "delete": {
      await remove(req.value);
      return list();
    }
    case "rematch": {
      const s = active(req.value);
      s.analysis = analyze(
        s.entry.board,
        s.tallies,
        crypto.getRandomValues(new Uint32Array(1))[0],
        s.analysis.cache,
        req.value.focus,
        s.analysis.match,
      );
      return view(s);
    }
    case "recalculate": {
      await verifyRevision(req.value);
      current = restore(active(req.value).entry);
      return view(current);
    }
    case "history": {
      const { history } = active(req.value).entry;
      const end = history.length - req.value.page * pageSize;
      return history.slice(Math.max(0, end - pageSize), end).reverse();
    }
    case "ranking": {
      const s = active(req.value);
      return ranked(s.entry.board, s.analysis.models, req.value.criterion);
    }
    case "intervals": {
      const s = active(req.value);
      return intervals(s.entry.board, s.analysis.models, req.value.criterion);
    }
    case "export": {
      await verifyRevision(req.value);
      const { board, baseline, history } = active(req.value).entry;
      const data: Backup = { format: "ranker-local-1", board, baseline, history };
      return new Blob([JSON.stringify(data)], { type: "application/json" });
    }
  }
}

let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<Request>) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id: data.id, value: await run(data) });
    } catch (error) {
      self.postMessage({
        id: data.id,
        error: error instanceof Error ? error.message : "브라우저 저장소를 확인해 주세요.",
      });
    }
  });
};
