// JS와 같은 초월함수와 합산 순서를 사용해 동점 판정과 선 탐색을 보존한다.
declare function exp(x: f64): f64;
declare function log(x: f64): f64;

// 부분집합을 비트 마스크로 표현한다. 항목 뒤 두 좌표는 2인·3인 동률의 로그 가중치다.
export class Choice {
  p: StaticArray<f64> = new StaticArray<f64>(8);
  mean: StaticArray<f64> = new StaticArray<f64>(5);
  cov: StaticArray<f64> = new StaticArray<f64>(25);

  evaluate(a: f64, b: f64, c: f64, pair: f64, triple: f64, size: i32): f64 {
    const p = this.p;
    p[1] = a;
    p[2] = b;
    p[3] = (b + a) * 0.5 + pair;
    let peak = max(max(a, b), p[3]);
    if (size === 3) {
      p[4] = c;
      p[5] = (c + a) * 0.5 + pair;
      p[6] = (c + b) * 0.5 + pair;
      const third = 1.0 / 3;
      p[7] = a * third + b * third + c * third + triple;
      peak = max(peak, max(max(c, p[5]), max(p[6], p[7])));
    }
    const stop = 1 << size;
    let sum = 0.0;
    for (let i = 1; i < stop; i++) sum += p[i] = exp(p[i] - peak);

    for (let i = 1; i < stop; i++) p[i] /= sum;
    this.moments(size);
    return peak + log(sum);
  }

  // 단독 선택과 동률의 확률 질량에서 E[X]와 Cov(X)의 아래 삼각 부분을 구한다.
  private moments(size: i32): void {
    const p = this.p,
      mean = this.mean,
      cov = this.cov;
    const n = size + 2,
      triple = size + 1;
    const all = size === 3 ? p[7] : 0.0;
    const ties = size === 3 ? p[3] + p[5] + p[6] : p[3];
    mean[size] = ties;
    mean[triple] = all;
    cov[size * n + size] = ties;
    cov[triple * n + triple] = all;
    cov[triple * n + size] = 0;
    for (let i = 0; i < size; i++) {
      const bit = 1 << i;
      let shared = 0.0;
      for (let j = 0; j < size; j++) {
        if (i === j) continue;
        const mass = p[bit | (1 << j)];
        shared += mass;
        if (j < i) cov[i * n + j] = mass / 4 + all / 9;
      }
      mean[i] = p[bit] + shared / 2 + all / 3;
      cov[i * n + i] = p[bit] + shared / 4 + all / 9;
      cov[size * n + i] = shared / 2;
      cov[triple * n + i] = all / 3;
    }
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) cov[i * n + j] -= mean[i] * mean[j];
  }
}
