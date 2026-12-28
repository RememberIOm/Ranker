import { utf8Length, type Vote } from "./domain.ts";

// IndexedDB의 블록 크기는 화면 페이지 크기와 독립적이다.
export const votesPerBlock = 50;
const unreadable = "이 브라우저에 랭킹이 없거나 내역을 읽을 수 없습니다.";

// 닫힌 블록은 저장된 JSON 그대로 보관한다. 마지막 블록만 수정할 수 있다.
export class VoteLog {
  readonly blocks: string[];
  private tail: Vote[] = [];
  length = 0;
  bytes = 2;

  constructor(blocks: string[] = []) {
    this.blocks = blocks;
    for (const block of blocks) this.bytes += utf8Length(block) - 1;
    if (blocks.length) {
      this.bytes--;
      this.tail = this.decode(blocks.length - 1);
      this.length = (blocks.length - 1) * votesPerBlock + this.tail.length;
    }
  }

  private decode(i: number) {
    const votes: Vote[] = JSON.parse(this.blocks[i]);
    if (
      !Array.isArray(votes) ||
      !votes.length ||
      votes.length > votesPerBlock ||
      (i < this.blocks.length - 1 && votes.length !== votesPerBlock)
    )
      throw Error(unreadable);
    return votes;
  }

  get last() {
    return this.tail.at(-1);
  }

  push(vote: Vote) {
    const encoded = JSON.stringify(vote);
    const index = Math.floor(this.length / votesPerBlock);
    if (this.tail.length === votesPerBlock) this.tail = [];
    this.blocks[index] = this.tail.length
      ? `${this.blocks[index].slice(0, -1)},${encoded}]`
      : `[${encoded}]`;
    this.tail.push(vote);
    this.bytes += utf8Length(encoded) + Number(this.length > 0);
    this.length++;
  }

  pop() {
    const vote = this.tail.pop();
    if (vote) {
      this.length--;
      this.bytes -= utf8Length(JSON.stringify(vote)) + Number(this.length > 0);
      if (this.tail.length) this.blocks[this.blocks.length - 1] = JSON.stringify(this.tail);
      else {
        this.blocks.pop();
        if (this.blocks.length) this.tail = this.decode(this.blocks.length - 1);
      }
    }
    return vote;
  }

  *[Symbol.iterator]() {
    for (let i = 0; i < this.blocks.length - 1; i++) yield* this.decode(i);
    yield* this.tail;
  }

  page(page: number, size: number) {
    const end = this.length - page * size;
    const start = Math.max(0, end - size);
    const result: Vote[] = [];
    for (let at = start; at < end; ) {
      const index = Math.floor(at / votesPerBlock);
      const block = index === this.blocks.length - 1 ? this.tail : this.decode(index);
      const offset = at % votesPerBlock;
      const count = Math.min(end - at, block.length - offset);
      result.push(...block.slice(offset, offset + count));
      at += count;
    }
    return result.reverse();
  }

  json() {
    return `[${this.blocks.map((s) => s.slice(1, -1)).join(",")}]`;
  }
}

export function packHistory(votes: Vote[]) {
  const blocks: string[] = [];
  for (let at = 0; at < votes.length; at += votesPerBlock)
    blocks.push(JSON.stringify(votes.slice(at, at + votesPerBlock)));
  return new VoteLog(blocks);
}
