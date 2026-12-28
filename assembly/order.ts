// 항목 ID 순으로 동률을 깨는 최소 차수 소거. 이웃의 합집합과 차수는 비트 집합으로 구한다.
export function minimumDegree(graph: Uint32Array, n: i32): Uint16Array {
  const width = (n + 31) >>> 5;
  const degree = new Int32Array(n);
  const order = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    let count = 0;
    for (let k = 0; k < width; k++) count += popcnt(graph[i * width + k]);
    degree[i] = count;
  }
  for (let at = 0; at < n; at++) {
    let min = 0;
    for (let j = 1; j < n; j++) if (degree[j] < degree[min]) min = j;
    if (degree[min] === n - at - 1) {
      for (let j = 0; j < n; j++) if (degree[j] < n) order[at++] = u16(j);
      break;
    }
    order[at] = u16(min);
    degree[min] = n;
    const base = min * width;
    for (let i = 0; i < width; i++) {
      for (let bits = graph[base + i]; bits; bits &= bits - 1) {
        const j = i * 32 + i32(ctz(bits));
        const dest = j * width;
        graph[dest + (min >>> 5)] &= ~(1 << min);
        // 합집합에는 자기 자신도 들어가므로 차수에서 한 개를 뺀다.
        let d = -1;
        for (let k = 0; k < width; k++) {
          const neighbors = graph[dest + k] | graph[base + k];
          graph[dest + k] = neighbors;
          d += popcnt(neighbors);
        }
        graph[dest + (j >>> 5)] &= ~(1 << j);
        degree[j] = d;
      }
    }
  }
  return order;
}

// 표본마다 안정 병합 정렬한 뒤 항목별 순위 빈도만 누적한다.
export function bounds(draws: Float64Array, n: i32, samples: i32, tail: i32): Uint16Array {
  const counts = new Uint16Array(n * n);
  let order = new Uint16Array(n);
  let temp = new Uint16Array(n);
  for (let i = 0; i < n; i++) order[i] = u16(i);
  for (let s = 0; s < samples; s++) {
    const base = s * n;
    for (let width = 1; width < n; width *= 2) {
      for (let start = 0; start < n; start += 2 * width) {
        const mid = min(n, start + width),
          end = min(n, mid + width);
        let a = start,
          b = mid;
        for (let k = start; k < end; k++) {
          if (a < mid && (b === end || draws[base + order[a]] >= draws[base + order[b]]))
            temp[k] = order[a++];
          else temp[k] = order[b++];
        }
      }
      const swap = order;
      order = temp;
      temp = swap;
    }
    for (let k = 0; k < n; k++) counts[order[k] * n + k]++;
  }
  const result = new Uint16Array(n * 2);
  for (let i = 0; i < n; i++) {
    let rank = 0,
      sum = 0;
    while (sum <= tail) sum += counts[i * n + rank++];
    result[2 * i] = u16(rank);
    while (sum < samples - tail) sum += counts[i * n + rank++];
    result[2 * i + 1] = u16(rank);
  }
  return result;
}
