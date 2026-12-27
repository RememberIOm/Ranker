"""Inference contracts: observations, rather than update order, determine ratings."""

import random
from collections import Counter
from itertools import pairwise, permutations

import numpy as np
import pytest
from scipy.special import logsumexp, roots_hermitenorm, softmax

from ranker.ballots import canonical_ranking
from ranker.rating_engine import (
    RankingLikelihood,
    choice_features,
    expected_information,
    fit_rankings,
    predict_pair,
)


def ranking_probability(mus, log_ties, ranking):
    """One ballot's probability, stage by stage, as an oracle for the vectorized fit."""
    ranking = canonical_ranking(ranking)
    remaining = sorted(*group for group in ranking)
    logp = 0.0
    for group in ranking:
        if len(remaining) == 1:
            break
        subsets, features = choice_features(len(remaining))
        scores = features @ np.array([mus[i] for i in remaining] + list(log_ties))
        selected = subsets.index(tuple(remaining.index(i) for i in group))
        logp += scores[selected] - logsumexp(scores)
        remaining = [i for i in remaining if i not in group]
    return float(np.exp(logp))


def approx_derivative(function, x):
    step = np.eye(len(x)) * 1e-5
    return np.stack(
        [
            (np.asarray(function(x + d)) - np.asarray(function(x - d))) / 2e-5
            for d in step
        ],
        axis=-1,
    )


def test_balanced_observations_are_order_independent():
    wins, losses = ((1,), (2,)), ((2,), (1,))
    batches = [
        [wins] * 10 + [losses] * 10,
        [losses] * 10 + [wins] * 10,
        [wins, losses] * 10,
    ]
    fits = [fit_rankings(batch, initial_sigma=2) for batch in batches]
    for fit in fits:
        assert fit.mean(1) == pytest.approx(fit.mean(2), abs=1e-8)
        assert predict_pair(fit, 1, 2)[0] == pytest.approx(predict_pair(fit, 1, 2)[2])
        np.testing.assert_allclose(fit.location, fits[0].location, atol=1e-8)


def test_disconnected_components_keep_unknown_relative_location():
    fit = fit_rankings([((1, 2),)] * 1000 + [((3, 4),)] * 1000)
    cov = fit.covariance([1, 2, 3, 4])[:4, :4]
    assert cov[0, 0] + cov[2, 2] - 2 * cov[0, 2] >= 4 - 1e-8
    assert cov[0, 0] + cov[1, 1] - 2 * cov[0, 1] < 8
    assert fit.mean(999) == 0
    assert fit.covariance([999])[0, 0] == 4


def test_one_win_retains_common_offset_variance():
    fit = fit_rankings([((1,), (2,))])
    cov = fit.covariance([1, 2])
    assert fit.mean(1) > 0 > fit.mean(2)
    assert cov[0, 1] > 0
    assert (cov[0, 0] + cov[1, 1] + 2 * cov[0, 1]) / 4 == pytest.approx(2)


@pytest.mark.parametrize(
    "groups", [((1,), (2,), (3,)), ((1,), (2, 3)), ((1, 2), (3,)), ((1, 2, 3),)]
)
def test_every_three_way_response_has_a_joint_likelihood(groups):
    fit = fit_rankings([groups] * 8)
    assert np.isfinite(fit.location).all()
    for upper, lower in pairwise(groups):
        assert min(fit.mean(i) for i in upper) > max(fit.mean(i) for i in lower)
    for group in groups:
        assert max(fit.mean(i) for i in group) - min(fit.mean(i) for i in group) < 1e-7


def test_rank_probabilities_partition_all_thirteen_outcomes():
    mu = {1: 1.3, 2: -0.8, 3: 0.4}
    ranks = [tuple((i,) for i in order) for order in permutations(mu)]
    for i in mu:
        tied = tuple(j for j in mu if j != i)
        ranks.extend([((i,), tied), (tied, (i,))])
    ranks.append(((1, 2, 3),))
    assert sum(ranking_probability(mu, (0.2, -0.4), r) for r in ranks) == pytest.approx(
        1
    )


def test_likelihood_derivatives_and_expected_information():
    objective = RankingLikelihood([(((1,), (2, 3)), 3), (((3,), (1,)), 2)], 4)
    x = np.array([0.8, -0.3, 0.2, -0.7, 0.4])
    _, gradient = objective.value_gradient(x)
    numeric_grad = approx_derivative(
        lambda y: objective.value_gradient(y)[0], x
    ).ravel()
    np.testing.assert_allclose(gradient, numeric_grad, atol=1e-6)
    numeric_hessian = approx_derivative(lambda y: objective.value_gradient(y)[1], x)
    np.testing.assert_allclose(objective.precision(x), numeric_hessian, atol=1e-6)
    info = expected_information(x[None, :], 3)[0]
    assert np.linalg.eigvalsh(info).min() > -1e-10
    np.testing.assert_allclose(info @ np.array([1, 1, 1, 0, 0]), 0, atol=1e-10)


def test_ties_are_learned_and_prediction_is_normalized():
    tied = fit_rankings([((1, 2),)] * 30)
    decisive = fit_rankings([((1,), (2,)), ((2,), (1,))] * 15)
    assert predict_pair(tied, 1, 2)[1] > predict_pair(decisive, 1, 2)[1]
    for sigma in (0.1, 2.0, 10.0):
        fit = fit_rankings([], initial_sigma=sigma)
        p = predict_pair(fit, 1, 2)
        assert min(p) >= 0
        assert sum(p) == pytest.approx(1, abs=1e-10)
        assert p[0] == pytest.approx(p[2], abs=1e-8)


def test_counted_observations_equal_expanded_and_tied_order_is_irrelevant():
    first = fit_rankings([((1,), (2, 3))] * 12)
    second = fit_rankings([((1,), (3, 2))], counts=[12])
    np.testing.assert_allclose(first.location, second.location, atol=1e-10)
    np.testing.assert_allclose(
        first.covariance([1, 2, 3]), second.covariance([1, 2, 3])
    )


def test_full_ballot_fisher_matches_all_thirteen_score_outer_products():
    x = np.array([0.8, -0.3, 0.2, -0.7, 0.4])
    ranks = [tuple((i,) for i in order) for order in permutations([1, 2, 3])]
    for iid in (1, 2, 3):
        tied = tuple(i for i in (1, 2, 3) if i != iid)
        ranks.extend([((iid,), tied), (tied, (iid,))])
    ranks.append(((1, 2, 3),))
    expected = np.zeros((5, 5))
    for ranking in ranks:

        def log_probability(y, ranking=ranking):
            return np.log(
                ranking_probability(
                    dict(zip([1, 2, 3], y[:3], strict=True)), tuple(y[3:]), ranking
                )
            )

        gradient = approx_derivative(log_probability, x)
        expected += np.exp(log_probability(x)) * np.outer(gradient, gradient)
    np.testing.assert_allclose(
        expected_information(x[None, :], 3)[0], expected, atol=1e-8
    )


@pytest.mark.parametrize("sigma", [0.1, 2.0, 10.0])
def test_prediction_against_independent_high_order_gaussian_quadrature(sigma):
    z, w = roots_hermitenorm(1024 if sigma == 10 else 128)
    w /= np.sqrt(2 * np.pi)
    d = np.broadcast_to(np.sqrt(2) * sigma * z[:, None], (len(z), len(z)))
    tie = np.broadcast_to(z[None, :], d.shape)
    point_probabilities = softmax(np.stack([d / 2, tie, -d / 2], axis=-1), axis=-1)
    reference = np.einsum("i,j,ijc->c", w, w, point_probabilities)
    prediction = predict_pair(fit_rankings([], initial_sigma=sigma), 1, 2)
    np.testing.assert_allclose(prediction, reference, atol=2e-8, rtol=0)


@pytest.mark.parametrize("seed", range(3))
def test_fit_converges_when_counts_scale_the_objective(seed):
    """An absolute gradient stop rejected these optimal fits under L-BFGS."""
    rng = random.Random(seed)
    rankings, counts = [], []
    for _ in range(600):
        ids = rng.sample(range(1, 101), rng.choice((2, 3)))
        rankings.append(tuple((i,) for i in ids))
        counts.append(rng.randint(1, 10_000))
    fit = fit_rankings(rankings, counts=counts)
    aggregated = Counter()
    for ranking, count in zip(rankings, counts, strict=True):
        aggregated[ranking] += count
    objective = RankingLikelihood(sorted(aggregated.items()), 4.0)
    value, gradient = objective.value_gradient(fit.location)
    step = np.linalg.solve(objective.precision(fit.location), gradient)
    # The Newton decrement estimates the remaining objective gap.
    assert gradient @ step <= 1e-12 * value


def test_joint_prediction_with_correlated_skills_and_tie_prevalence():
    """혼합 대결로 적합한 비대칭 분포를 독립적인 Gauss–Hermite 적분과 비교합니다."""
    from ranker.rating_engine import predict_pairs

    fit = fit_rankings(
        [((1,), (2,)), ((2, 3), (1,)), ((3,), (1, 2)), ((1, 3),)],
        counts=[12, 3, 5, 1],
    )
    ids = [1, 2, 3, 4]
    cov = fit.covariance(ids)
    nodes, weights = roots_hermitenorm(128)
    points = np.stack(np.meshgrid(nodes, nodes), axis=-1)
    pairs = [(1, 2), (2, 1), (3, 4), (4, 1)]
    expected = []
    for a, b in pairs:
        projection = np.zeros((2, len(ids) + 2))
        projection[0, a - 1] = 1
        projection[0, b - 1] = -1
        projection[1, -2] = 1
        factor = np.linalg.cholesky(projection @ cov @ projection.T)
        d, tie = (points @ factor.T + [fit.mean(a) - fit.mean(b), fit.location[-2]]).T
        probs = softmax(np.stack((d / 2, tie, -d / 2), axis=-1), axis=-1)
        expected.append(np.einsum("i,j,ijc->c", weights, weights, probs) / (2 * np.pi))
    np.testing.assert_allclose(predict_pairs(fit, pairs), expected, atol=2e-10, rtol=0)
