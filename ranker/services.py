"""Display and matchmaking based on the fitted joint ranking model."""

import math
import random
from bisect import bisect_right
from itertools import batched, combinations
from typing import Any

import numpy as np
from scipy.special import owens_t

from ranker.rating_engine import MAP_TOLERANCE, expected_information, predict_pair
from ranker.schemas import vote_ids

# ranker.store가 이 모듈을 import하므로 타입 힌트용 이름은 늦게 불러옵니다.
lazy from ranker.store import DataStore


def display_rating(store: DataStore, mu: float) -> float:
    return mu * store.settings["display_scale"] + store.settings["display_center"]


def display_uncertainty(store: DataStore, sigma_sq: float) -> float:
    return math.sqrt(sigma_sq) * store.settings["display_scale"]


def get_match_probabilities(
    store: DataStore, key: str, a: int, b: int
) -> dict[str, float]:
    probabilities = predict_pair(store.posterior(key), a, b)
    # Largest remainder rounding keeps every value nonnegative and the sum 100%.
    scaled = np.array(probabilities) * 1000
    ticks = np.floor(scaled).astype(int)
    for i in np.argsort(-(scaled - ticks))[: 1000 - int(ticks.sum())]:
        ticks[i] += 1
    return dict(
        zip(("win_a", "draw", "win_b"), (float(x) / 10 for x in ticks), strict=True)
    )


MIN_EVALUATIONS = 5
TOP_RANK = 5


def under_evaluated(item: dict) -> bool:
    return any(n < MIN_EVALUATIONS for n in item["criterion_matches"].values())


def ranked_items(
    store: DataStore, sort_by: str = "total"
) -> list[tuple[dict, float, int]]:
    """표시 배율과 중심점이 순서와 공동 순위에 영향을 주지 않도록 μ로 정렬합니다."""
    weights = [(c["key"], c["weight"]) for c in store.criteria]
    total_weight = sum(weight for _, weight in weights)
    key = sort_by.removeprefix("criterion:")
    scored = []
    for item in store.items:
        mu = item["mu"]
        total = sum(mu[k] * w for k, w in weights) / total_weight if weights else 0.0
        score = total if sort_by == "total" else mu[key]
        scored.append((item, total, score))
    scored.sort(key=lambda row: -row[2])
    ranked = []
    # 같은 최적점도 Newton 시작점에 따라 마지막 자릿수가 달라집니다.
    # 그룹 첫 점수와 비교해 작은 차이가 연쇄적으로 합쳐지지 않게 합니다.
    start = 0
    while start < len(scored):
        end = start + 1
        while end < len(scored) and math.isclose(
            scored[start][2],
            scored[end][2],
            abs_tol=MAP_TOLERANCE,
            rel_tol=MAP_TOLERANCE,
        ):
            end += 1
        tied = scored[start:end]
        if len(tied) > 1:
            tied.sort(key=lambda row: (row[0]["name"], row[0]["id"]))
        ranked.extend((item, total, start + 1) for item, total, _ in tied)
        start = end
    return ranked


# A bounded, uniformly sampled search. These limits bound latency, not confidence.
RECENT_VOTES = 5
_MATCH_POOL_SIZE = 64
_MATCH_CANDIDATES = 512


def candidate_utilities(
    store: DataStore, pool: list[dict], candidates: list[tuple[int, ...]]
) -> np.ndarray:
    """Expected reduction of composite pair-order Brier risk per choice.

    The full-ballot Fisher matrix gives a local Gaussian covariance update. If
    rho is the fraction of difference variance resolved, the expected reduction
    in binary Brier risk is Phi_2(z,z;rho)-Phi(z)^2. Integrate its derivative in
    rho after t=sin(theta). This targets uncertain *orders*, including initially
    equal means. It remains a local design approximation, not exact EIG.

    A Beta-smoothed response fraction discounts persistently skipped criteria;
    this planning estimate is not an outcome-dependent missing-data likelihood.
    """
    if not candidates:
        return np.zeros(0)
    n, size = len(pool), len(candidates[0])
    total_weight = sum(c["weight"] for c in store.criteria)
    if not total_weight:
        return np.zeros(len(candidates))
    ids = [item["id"] for item in pool]
    composite_mean = np.zeros(n)
    composite_covariance = np.zeros((n, n))
    models = []
    observed = set()
    for criterion in store.criteria:
        key = criterion["key"]
        posterior = store.posterior(key)
        observed.update(i for i, iid in enumerate(ids) if iid in posterior.index)
        covariance = posterior.covariance(ids)
        means = np.array(
            [posterior.mean(iid) for iid in ids] + posterior.location[-2:].tolist()
        )
        weight = criterion["weight"] / total_weight
        composite_mean += weight * means[:n]
        composite_covariance += weight**2 * covariance[:n, :n]
        models.append((means, covariance, weight**2 * store.response_rate(key)))

    # 관측이 전혀 없는 항목은 모든 기준에서 서로 교환 가능합니다.
    # 같은 후보의 점수는 한 번만 구하고, 원래 후보별 선택 확률은 유지합니다.
    positions = None
    if len(observed) < n:
        representatives = {}
        unique = []
        positions = []
        for candidate in candidates:
            signature = tuple(i for i in candidate if i in observed)
            if signature not in representatives:
                representatives[signature] = len(unique)
                unique.append(candidate)
            positions.append(representatives[signature])
        candidates = unique

    a, b = np.triu_indices(n, 1)
    variance = (
        composite_covariance[a, a]
        + composite_covariance[b, b]
        - 2 * composite_covariance[a, b]
    )
    z = np.abs(composite_mean[a] - composite_mean[b]) / np.sqrt(variance)
    # t = tan(π/4 − θ/2)로 치환하면 적분은 Owen의 T 함수 두 값의 차이입니다.
    baseline = owens_t(z, 1)
    scores = []
    # 후보별 n×n 행렬은 한 번에 한 묶음만 만듭니다.
    for batch in batched(candidates, 32, strict=False):
        indices = np.array([(*candidate, n, n + 1) for candidate in batch])
        resolved = np.zeros((len(batch), n, n))
        for means, covariance, scale in models:
            local = covariance[indices[:, :, None], indices[:, None, :]]
            cross = covariance[:n, indices].transpose(1, 0, 2)
            fisher = expected_information(means[indices], size)
            reduction = np.linalg.solve(np.eye(size + 2) + fisher @ local, fisher)
            resolved += (cross @ (scale * reduction)) @ cross.swapaxes(1, 2)
        diagonal = resolved.diagonal(axis1=1, axis2=2)
        diff = diagonal[:, a] + diagonal[:, b] - 2 * resolved[:, a, b]
        # ρ = diff / variance를 대입해 중간 배열을 줄입니다.
        np.clip(diff, 0, variance, out=diff)
        upper = variance - diff
        upper /= variance + diff
        np.sqrt(upper, out=upper)
        owens_t(z, upper, out=upper)
        scores.append((baseline - upper).mean(axis=1) * (2 / (size - 1)))
    values = np.concatenate(scores)
    return values if positions is None else values[positions]


def _sample_candidates(
    pool_size: int, size: int, *, focused: bool
) -> list[tuple[int, ...]]:
    available = pool_size - 1 if focused else pool_size
    pick = size - 1 if focused else size
    count = math.comb(available, pick)
    indices = range(int(focused), pool_size)
    if count <= _MATCH_CANDIDATES:
        return [(0, *tail) if focused else tail for tail in combinations(indices, pick)]

    # 조합 번호를 비복원 추출하고, 각 번호를 Σ C(iₖ, k)로 분해합니다.
    # 이미 뽑힌 후보를 다시 뽑거나 전체 조합을 열거하지 않습니다.
    columns = [[math.comb(i, k) for i in range(available)] for k in range(pick, 0, -1)]
    result = []
    for rank in random.sample(range(count), _MATCH_CANDIDATES):
        tail = []
        for column in columns:
            index = bisect_right(column, rank) - 1
            rank -= column[index]
            tail.append(indices[index])
        tail.reverse()
        result.append((0, *tail) if focused else tuple(tail))
    return result


def select_match(
    store: DataStore, size: int, focus_id: int | None = None
) -> tuple[dict, ...] | None:
    """size개 항목의 대결을 고릅니다. 고를 수 없으면 None입니다."""
    if len(store.items) < size:
        return None
    focus = store.get_item(focus_id) if focus_id is not None else None
    if focus_id is not None and focus is None:
        return None
    others = [item for item in store.items if item["id"] != focus_id]
    limit = _MATCH_POOL_SIZE - bool(focus)
    pool = random.sample(others, min(limit, len(others)))
    if focus is not None:
        pool.insert(0, focus)
    options = _sample_candidates(len(pool), size, focused=focus is not None)
    recent = store.recent_votes()
    if active := store.active_round:
        recent.append(active)
    recent_pairs = set()
    for payload in recent:
        recent_pairs.update(
            frozenset(pair) for pair in combinations(vote_ids(payload), 2)
        )
    if recent_pairs:
        repeats = [
            sum(
                frozenset((pool[i]["id"], pool[j]["id"])) in recent_pairs
                for i, j in combinations(candidate, 2)
            )
            for candidate in options
        ]
        least = min(repeats)
        options = [
            candidate
            for candidate, repeated in zip(options, repeats, strict=True)
            if repeated == least
        ]
    if len(options) == 1:
        chosen = options[0]
    elif all(not store.posterior(c["key"]).item_ids for c in store.criteria):
        # 관측 전에는 모든 후보의 사전분포와 기대 효용이 같습니다.
        chosen = random.choice(options)
    else:
        scores = candidate_utilities(store, pool, options)
        best = float(scores.max())
        tied = np.flatnonzero(np.isclose(scores, best, rtol=1e-10, atol=1e-14))
        chosen = options[int(random.choice(tied))]
    selected = [pool[i] for i in chosen]
    random.shuffle(selected)
    return tuple(selected)


# Dense joint sampling is O(n^3); beyond this the page shows point ranks only.
_RANK_SAMPLE_ITEMS = 1000


def rank_uncertainty(
    store: DataStore, sort_by: str, ordered_ids: list[int], samples: int = 1000
) -> dict[str, Any] | None:
    """90% rank intervals and adjacent-order confidence from the joint Laplace fit.

    Draws composite scores from the per-criterion Gaussian approximations, which
    are independent across criteria. A fixed seed keeps a page stable on reload.
    """
    items = store.items
    criteria = (
        store.criteria
        if sort_by == "total"
        else [c for c in store.criteria if "criterion:" + c["key"] == sort_by]
    )
    if not 2 <= len(items) <= _RANK_SAMPLE_ITEMS or not criteria:
        return None
    ids = [item["id"] for item in items]
    rng = np.random.default_rng(0)
    total_weight = sum(c["weight"] for c in criteria)
    draws = np.zeros((samples, len(ids)))
    for criterion in criteria:
        key = criterion["key"]
        weight = criterion["weight"] / total_weight
        posterior = store.posterior(key)
        draws += weight * posterior.sample(ids, samples, rng)
    ranks = np.empty((samples, len(ids)), dtype=np.int32)
    np.put_along_axis(
        ranks, np.argsort(-draws, axis=1), np.arange(1, len(ids) + 1), axis=1
    )
    low, high = np.percentile(ranks, [5, 95], axis=0, method="nearest")
    # 실제 랭킹 표에 표시되는 MAP 순서와 동일하게 정렬해 in-sample 편향을 피합니다.
    index = {iid: i for i, iid in enumerate(ids)}
    order = [index[iid] for iid in ordered_ids]
    adjacent = (draws[:, order[:-1]] > draws[:, order[1:]]).mean(axis=0)
    return {
        "intervals": {
            iid: (int(lo), int(hi)) for iid, lo, hi in zip(ids, low, high, strict=True)
        },
        "adjacent_confidence": float(adjacent.mean()),
    }
