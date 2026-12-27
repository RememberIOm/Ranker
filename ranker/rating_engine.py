"""Static generalized Plackett–Luce MAP fit and joint Laplace uncertainty.

A ballot is an ordered partition of two or three items. Each choice selects a
nonempty tied subset with log weight mean(skill) + log(tie prevalence).
Independent N(0, initial_sigma²) skills and N(0, 1) log tie prevalences make the
objective strictly convex. No online updates or pseudo-independent rank breaking.
"""

import math
from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass
from functools import cached_property, lru_cache
from itertools import combinations

import numpy as np
from numpy.typing import NDArray
from scipy.linalg import LinAlgError, cho_factor, cho_solve, solve_triangular
from scipy.special import softmax

from ranker.ballots import MAX_ID, Ranking, canonical_ranking

ALGORITHM_VERSION = "gpl-map-v2"
# 한 기준에서 Cholesky 인자 하나가 약 18 MB가 되는 크기입니다.
MAX_ITEMS = 1_500
MAP_TOLERANCE = 1e-13


class FitConvergenceError(RuntimeError):
    """A fit must converge before replacing any saved rating."""


@lru_cache(maxsize=2)
def choice_features(size: int) -> tuple[tuple[tuple[int, ...], ...], NDArray]:
    subsets = tuple(
        group for n in range(1, size + 1) for group in combinations(range(size), n)
    )
    features = np.zeros((len(subsets), size + 2))
    for row, group in enumerate(subsets):
        features[row, list(group)] = 1 / len(group)
        if len(group) > 1:
            features[row, size + len(group) - 2] = 1
    return subsets, features


@dataclass
class _ChoiceStages:
    """남은 항목 수가 같은 단계는 선택지와 특성 행렬을 공유합니다."""

    indices: NDArray
    features: NDArray
    selected: NDArray
    counts: NDArray
    offsets: NDArray


def _feature_covariance(probabilities: NDArray, features: NDArray) -> NDArray:
    """선택지 특성의 공분산은 단계별 Hessian이자 Fisher 정보입니다."""
    mean = probabilities @ features
    second = (features[:, :, None] * features[:, None, :]).reshape(len(features), -1)
    return (probabilities @ second).reshape(
        -1, features.shape[1], features.shape[1]
    ) - mean[:, :, None] * mean[:, None, :]


class RankingLikelihood:
    """같은 단계의 모든 관측을 행렬 연산으로 처리합니다."""

    def __init__(self, observations: list[tuple[Ranking, int]], prior_variance: float):
        self.item_ids = sorted(
            {*group for groups, _ in observations for group in groups}
        )
        if len(self.item_ids) > MAX_ITEMS:
            raise ValueError(
                f"삭제된 대결 상대를 포함해 기준당 {MAX_ITEMS:,}개까지 계산할 수 있습니다."
            )
        index = {iid: i for i, iid in enumerate(self.item_ids)}
        n = len(index)
        self.prior_precision = np.full(n + 2, 1 / prior_variance)
        self.prior_precision[n:] = 1
        stages = {2: [], 3: []}
        for groups, count in observations:
            remaining = sorted(*group for group in groups)
            for group in groups:
                size = len(remaining)
                if size == 1:
                    break
                subsets, _ = choice_features(size)
                selected = subsets.index(tuple(remaining.index(i) for i in group))
                stages[size].append(
                    [*(index[i] for i in remaining), n, n + 1, selected, count]
                )
                remaining = [i for i in remaining if i not in group]
        self.batches = []
        for size, rows in stages.items():
            if rows:
                values = np.asarray(rows, dtype=np.int64)
                self.batches.append(
                    _ChoiceStages(
                        values[:, :-2],
                        choice_features(size)[1],
                        values[:, -2],
                        values[:, -1].astype(float),
                        (values[:, :-2, None] + (n + 2) * values[:, None, :-2]).ravel(),
                    )
                )

    def value_gradient(self, x: NDArray) -> tuple[float, NDArray]:
        gradient = x * self.prior_precision
        value = 0.5 * (gradient @ x)
        for batch in self.batches:
            scores = x[batch.indices] @ batch.features.T
            scores -= scores.max(axis=1, keepdims=True)
            selected = np.arange(len(scores)), batch.selected
            observed = scores[selected]
            # 로그 정규화 상수와 확률 계산에서 지수 연산을 공유합니다.
            np.exp(scores, out=scores)
            totals = scores.sum(axis=1)
            value += batch.counts @ (np.log(totals) - observed)
            scores /= totals[:, None]
            scores[selected] -= 1
            local = (scores @ batch.features) * batch.counts[:, None]
            np.add.at(gradient, batch.indices.ravel(), local.ravel())
        return float(value), gradient

    def precision(self, x: NDArray) -> NDArray:
        """Cholesky 분해가 복사 없이 쓸 수 있게 열 우선 순서로 만듭니다."""
        n = len(x)
        result = np.zeros((n, n), order="F")
        np.fill_diagonal(result, self.prior_precision)
        for batch in self.batches:
            probs = softmax(x[batch.indices] @ batch.features.T, axis=1)
            blocks = _feature_covariance(probs, batch.features)
            blocks *= batch.counts[:, None, None]
            np.add.at(result.ravel(order="F"), batch.offsets, blocks.ravel())
        return result


@dataclass
class Posterior:
    """Laplace approximation. `factor` is the lower Cholesky factor of the
    precision; only its lower triangle is meaningful."""

    item_ids: tuple[int, ...]
    location: NDArray
    factor: NDArray
    prior_variance: float

    @cached_property
    def index(self) -> dict[int, int]:
        return {iid: i for i, iid in enumerate(self.item_ids)}

    def mean(self, iid: int) -> float:
        return float(self.location[self.index[iid]]) if iid in self.index else 0.0

    def covariance(self, ids: list[int]) -> NDArray:
        """Joint covariance of requested skills followed by the two tie parameters.

        Unobserved items retain independent priors; solving selected columns avoids
        constructing a dense inverse of every item in a large ranking.
        """
        if len(set(ids)) != len(ids):
            raise ValueError("중복된 항목입니다.")
        n = len(self.item_ids)
        indices = [self.index.get(i) for i in ids] + [n, n + 1]
        known = [(row, idx) for row, idx in enumerate(indices) if idx is not None]
        rows, cols = zip(*known, strict=True)
        rhs = np.zeros((n + 2, len(known)), order="F")
        rhs[list(cols), np.arange(len(known))] = 1
        # 필요한 열만 L⁻¹에서 구합니다. 이 열들의 내적이 결합 공분산입니다.
        solved = solve_triangular(
            self.factor, rhs, lower=True, overwrite_b=True, check_finite=False
        )
        result = np.zeros((len(ids) + 2, len(ids) + 2))
        result[np.ix_(rows, rows)] = solved.T @ solved
        for row, idx in enumerate(indices):
            if idx is None:
                result[row, row] = self.prior_variance
        return result

    def marginal_variances(self) -> dict[int, float]:
        """L⁻¹의 열별 제곱합을 구합니다. 대각선 위의 0과 동률 계수 열은 생략합니다."""
        n = len(self.item_ids)
        variances = np.empty(n)
        block_size = 256
        for start in range(0, n, block_size):
            width = min(block_size, n - start)
            rhs = np.eye(len(self.location) - start, width, order="F")
            block = solve_triangular(
                self.factor[start:, start:],
                rhs,
                lower=True,
                overwrite_b=True,
                check_finite=False,
            )
            variances[start : start + width] = np.einsum("ij,ij->j", block, block)
        return dict(zip(self.item_ids, variances.tolist(), strict=True))

    def sample(self, ids: list[int], samples: int, rng: np.random.Generator) -> NDArray:
        """Joint draws of the requested skills, shaped (samples, len(ids)).

        location + L⁻ᵀz has covariance (LLᵀ)⁻¹, so the dense covariance is never
        formed. Unobserved items keep independent prior draws.
        """
        observed = [
            (col, self.index[iid]) for col, iid in enumerate(ids) if iid in self.index
        ]
        if not observed:
            return rng.standard_normal((samples, len(ids))) * math.sqrt(
                self.prior_variance
            )
        noise = rng.standard_normal((samples, len(self.location))).T
        joint = solve_triangular(
            self.factor,
            noise,
            lower=True,
            trans="T",
            check_finite=False,
            overwrite_b=True,
        )
        joint += self.location[:, None]
        if len(observed) == len(ids):
            return joint[[row for _, row in observed]].T
        draws = np.empty((samples, len(ids)))
        obs_cols, obs_rows = zip(*observed, strict=True)
        obs_col_set = set(obs_cols)
        unobs_cols = [col for col in range(len(ids)) if col not in obs_col_set]
        draws[:, obs_cols] = joint[list(obs_rows)].T
        draws[:, unobs_cols] = rng.standard_normal(
            (samples, len(unobs_cols))
        ) * math.sqrt(self.prior_variance)
        return draws

    def to_dict(self) -> dict:
        """The factor is not saved; restore_posterior rebuilds it."""
        return {
            "algorithm_version": ALGORITHM_VERSION,
            "item_ids": list(self.item_ids),
            "location": self.location.tolist(),
            "prior_variance": self.prior_variance,
        }


def _cholesky(precision: NDArray) -> NDArray | None:
    """Lower factor, overwriting the precision so one n×n array stays alive."""
    try:
        return cho_factor(precision, lower=True, overwrite_a=True)[0]
    except LinAlgError, ValueError:
        return None


def _newton(objective: RankingLikelihood, x: NDArray) -> tuple[NDArray, NDArray]:
    """Damped Newton with the exact Hessian of the strictly convex objective.

    Returns the optimum and the Cholesky factor of its precision. Stops when the
    Newton decrement, an affine-invariant estimate of the remaining objective gap,
    is negligible. Absolute gradient thresholds grow with counts.
    """
    value, gradient = objective.value_gradient(x)
    for _ in range(100):
        factor = _cholesky(objective.precision(x))
        if factor is None:
            break
        step = cho_solve((factor, True), -gradient, check_finite=False)
        decrement = float(-gradient @ step)
        if not math.isfinite(decrement):
            break
        if decrement == 0:
            return x, factor
        del factor
        if decrement <= MAP_TOLERANCE * max(1.0, abs(value)):
            # The last step squares the remaining error, so warm and cold starts
            # land on the same optimum up to rounding.
            x = x + step
            factor = _cholesky(objective.precision(x))
            if factor is None:
                break
            return x, factor
        scale = 1.0
        while scale > 1e-12:
            candidate = x + scale * step
            new_value, new_gradient = objective.value_gradient(candidate)
            if new_value <= value - 0.25 * scale * decrement:
                break
            scale /= 2
        else:
            break
        x, value, gradient = candidate, new_value, new_gradient
    raise FitConvergenceError("점수를 계산하지 못해 저장하지 않았습니다.")


def _objective(
    rankings: Iterable[Ranking], counts: Iterable[int] | None, prior_variance: float
) -> RankingLikelihood:
    aggregated = Counter()
    weighted = (
        ((r, 1) for r in rankings)
        if counts is None
        else zip(rankings, counts, strict=True)
    )
    for groups, count in weighted:
        if type(count) is not int or count < 1:
            raise ValueError("관측 수는 양의 정수여야 합니다.")
        ranking = canonical_ranking(groups)
        aggregated[ranking] += count
        if aggregated[ranking] > MAX_ID:
            raise ValueError("관측 수가 저장 범위를 넘습니다.")
    return RankingLikelihood(sorted(aggregated.items()), prior_variance)


def fit_rankings(
    rankings: Iterable[Ranking],
    *,
    counts: Iterable[int] | None = None,
    initial_sigma: float = 2.0,
    start: dict | None = None,
) -> Posterior:
    """MAP fit. `start` is a previous fit's saved state; after one added or
    removed ballot its location is about three Newton steps from the optimum."""
    if not math.isfinite(initial_sigma) or not 0.1 <= initial_sigma <= 10:
        raise ValueError("초기 표준편차는 0.1~10이어야 합니다.")
    objective = _objective(rankings, counts, initial_sigma**2)
    x = np.zeros(len(objective.item_ids) + 2)
    if start is not None:
        previous = dict(zip(start["item_ids"], start["location"][:-2], strict=True))
        x[:-2] = [previous.get(iid, 0.0) for iid in objective.item_ids]
        x[-2:] = start["location"][-2:]
    x, factor = _newton(objective, x)
    return Posterior(tuple(objective.item_ids), x, factor, initial_sigma**2)


def restore_posterior(
    state: dict, rankings: Iterable[Ranking], *, counts: Iterable[int]
) -> Posterior:
    """Rebuild a saved fit; the precision is the exact Hessian at its location."""
    objective = _objective(rankings, counts, state["prior_variance"])
    if objective.item_ids != list(state["item_ids"]):
        raise ValueError("평점 모형과 관측의 항목이 다릅니다.")
    location = np.array(state["location"])
    factor = _cholesky(objective.precision(location))
    if factor is None:
        raise FitConvergenceError("점수를 계산하지 못해 저장하지 않았습니다.")
    return Posterior(
        tuple(objective.item_ids), location, factor, state["prior_variance"]
    )


def _normal_grid(spread: float) -> tuple[NDArray, NDArray]:
    """표준정규 적분에서 로짓 기울기 차이에 따라 사다리꼴 간격을 정합니다.

    허수 방향으로 a만큼 이동해도 로짓 위상 차이가 2π/3 이하이면
    softmax의 절댓값은 2 이하입니다. 양쪽 경계의 정규 밀도 적분을
    이용한 무한 사다리꼴 오차 상계는 4 exp(a²/2) / expm1(2πa/h)입니다.
    """
    budget = -math.log(1e-12)
    radius = math.sqrt(2 * budget)
    a = min(radius, 2 * math.pi / (3 * spread)) if spread else radius
    step = 2 * math.pi * a / (budget + a * a / 2)
    width = math.ceil(radius / step)
    points = np.arange(-width, width + 1) * step
    weights = np.exp(-0.5 * points**2)
    return points, weights / weights.sum()


def predict_pairs(posterior: Posterior, pairs: list[tuple[int, int]]) -> NDArray:
    """실력 차와 동률 계수를 독립 표준정규 좌표로 바꿔 결합 확률을 적분합니다."""
    if not pairs:
        return np.empty((0, 3))
    if any(a == b for a, b in pairs):
        raise ValueError("서로 다른 항목을 비교해야 합니다.")
    ids = sorted({*pair for pair in pairs})
    index = {iid: i for i, iid in enumerate(ids)}
    covariance = posterior.covariance(ids)
    a = np.array([index[pair[0]] for pair in pairs])
    b = np.array([index[pair[1]] for pair in pairs])
    delta = np.array([posterior.mean(x) - posterior.mean(y) for x, y in pairs])
    tie = float(posterior.location[-2])
    tie_sd = math.sqrt(max(0.0, covariance[-2, -2]))
    slope = (
        (covariance[a, -2] - covariance[b, -2]) / tie_sd
        if tie_sd
        else np.zeros(len(pairs))
    )
    difference_sd = np.sqrt(
        np.maximum(
            0.0, covariance[a, a] + covariance[b, b] - 2 * covariance[a, b] - slope**2
        )
    )

    # 세 로짓은 (d/2, log_tie, -d/2)입니다. 각 축에 필요한 최대 기울기
    # 차이로 격자를 잡고, 한 번에 한 쌍만 적분해 임시 배열 크기를 제한합니다.
    max_slope = float(np.max(np.abs(slope)))
    u, wu = _normal_grid(max(max_slope, tie_sd + max_slope / 2))
    v, wv = _normal_grid(float(difference_sd.max()))
    log_tie = tie + tie_sd * u[:, None]
    result = np.empty((len(pairs), 3))
    for i in range(len(pairs)):
        half = (delta[i] + slope[i] * u[:, None] + difference_sd[i] * v) / 2
        offset = np.maximum(np.abs(half), log_tie)
        win = np.exp(half - offset)
        draw = np.exp(log_tie - offset)
        loss = np.exp(-half - offset)
        mass = (wu[:, None] * wv) / (win + draw + loss)
        result[i] = [np.sum(mass * outcome) for outcome in (win, draw, loss)]
    if not np.isfinite(result).all():
        raise FitConvergenceError("예상 확률을 계산하지 못했습니다.")
    return result / result.sum(axis=1, keepdims=True)


def predict_pair(posterior: Posterior, a: int, b: int) -> tuple[float, float, float]:
    return tuple(float(p) for p in predict_pairs(posterior, [(a, b)])[0])


def expected_information(locations: NDArray, size: int) -> NDArray:
    """Expected full-ballot Fisher information at the supplied MAP locations."""
    _, features = choice_features(size)
    probabilities = softmax(locations @ features.T, axis=1)
    info = _feature_covariance(probabilities, features)
    if size == 3:
        # Only a singleton first choice leaves a second informative stage.
        for first in range(3):
            remaining = [i for i in range(3) if i != first] + [3, 4]
            sub = expected_information(locations[:, remaining], 2)
            info[:, np.array(remaining)[:, None], remaining] += (
                probabilities[:, first, None, None] * sub
            )
    return info
