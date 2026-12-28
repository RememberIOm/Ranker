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

// 표본의 최댓값부터 최솟값까지 n개 구간으로 나눈다. 구간 내부는 원래 f64로
// 안정 병합 정렬하므로 매우 가까운 두 값과 동점의 순서까지 보존된다.
function sortBucket(
  draws: Float64Array,
  base: i32,
  order: Uint16Array,
  temp: Uint16Array,
  lo: i32,
  hi: i32,
): void {
  for (let width = 1; width < hi - lo; width *= 2) {
    for (let start = lo; start + width < hi; start += 2 * width) {
      const mid = start + width,
        end = min(hi, mid + width);
      if (draws[base + order[mid - 1]] >= draws[base + order[mid]]) continue;
      let a = start,
        b = mid;
      for (let k = start; k < end; k++) {
        if (a < mid && (b === end || draws[base + order[a]] >= draws[base + order[b]]))
          temp[k] = order[a++];
        else temp[k] = order[b++];
      }
      for (let k = start; k < end; k++) order[k] = temp[k];
    }
  }
}

export function bounds(draws: Float64Array, n: i32, samples: i32, tail: i32): Uint16Array {
  const counts = new Uint16Array(n * n);
  const order = new Uint16Array(n);
  const temp = new Uint16Array(n),
    bucket = new Uint16Array(n);
  const cursor = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = u16(i);
  for (let s = 0; s < samples && n > 0; s++) {
    const base = s * n;
    let low = draws[base],
      high = low;
    for (let i = 1; i < n; i++) {
      low = min(low, draws[base + i]);
      high = max(high, draws[base + i]);
    }
    if (high > low) {
      cursor.fill(0);
      const scale = f64(n - 1) / (high - low);
      for (let i = 0; i < n; i++) {
        const key = min(n - 1, i32((high - draws[base + i]) * scale));
        bucket[i] = u16(key);
        cursor[key]++;
      }
      let total = 0;
      for (let i = 0; i < n; i++) {
        const count = cursor[i];
        cursor[i] = total;
        total += count;
      }
      for (let i = 0; i < n; i++) {
        const id = order[i];
        const pos = cursor[bucket[id]]++;
        temp[pos] = id;
      }
      let lo = 0;
      for (let i = 0; i < n; i++) {
        const hi = cursor[i];
        if (hi - lo > 1) sortBucket(draws, base, temp, order, lo, hi);
        lo = hi;
      }
      order.set(temp);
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
