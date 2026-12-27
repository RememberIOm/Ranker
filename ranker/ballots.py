"""대결 방식과 무관하게 동률 그룹을 순서대로 나열한 순위 응답을 만듭니다."""

from collections.abc import Iterable

MAX_ID = 2**63 - 1
Ranking = tuple[tuple[int, ...], ...]


_BAD_BALLOT = "대결 정보가 올바르지 않습니다. 새로고침한 뒤 다시 투표하세요."


def canonical_ranking(groups: Iterable[Iterable[int]]) -> Ranking:
    result = tuple(tuple(group) for group in groups)
    if not all(result):
        raise ValueError(_BAD_BALLOT)
    _validate_ids([*group for group in result])
    return tuple(tuple(sorted(group)) if len(group) > 1 else group for group in result)


def _validate_ids(ids: list[int]) -> None:
    if (
        len(ids) not in (2, 3)
        or any(type(i) is not int or not 0 < i <= MAX_ID for i in ids)
        or len(set(ids)) != len(ids)
    ):
        raise ValueError(_BAD_BALLOT)


def ballot_ranking(ids: list[int], vote: str | dict[str, str]) -> Ranking | None:
    """건너뛰기와 동률을 구분하고 미완성 응답은 거절합니다."""
    _validate_ids(ids)
    if vote == "skip":
        return None
    if len(ids) == 2:
        a, b = ids
        if vote == "1":
            return ((a,), (b,))
        if vote == "2":
            return ((b,), (a,))
        if vote == "draw":
            return (tuple(sorted(ids)),)
        raise ValueError(_BAD_BALLOT)
    if not isinstance(vote, dict) or not vote.keys() <= {str(i) for i in ids}:
        raise ValueError(_BAD_BALLOT)
    roles = {int(k): v for k, v in vote.items()}
    if any(role not in ("best", "worst", "tied") for role in roles.values()):
        raise ValueError(_BAD_BALLOT)
    best = [i for i, role in roles.items() if role == "best"]
    worst = [i for i, role in roles.items() if role == "worst"]
    tied = [i for i, role in roles.items() if role == "tied"]
    if len(best) == len(worst) == 1 and not tied:
        middle = [i for i in ids if i not in roles]
        return canonical_ranking([best, middle, worst])
    if len(best) == 1 and not worst and len(tied) == 2:
        return canonical_ranking([best, tied])
    if len(worst) == 1 and not best and len(tied) == 2:
        return canonical_ranking([tied, worst])
    if not best and not worst and len(tied) == 3:
        return canonical_ranking([tied])
    raise ValueError("최하 항목이나 동률을 마저 고르세요.")
