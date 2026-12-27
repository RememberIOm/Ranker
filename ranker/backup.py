"""백업 형식과 직렬화, 불러온 뒤 투표를 취소할 수 있는지 검증합니다."""

import json
from collections import Counter
from typing import Any

from ranker.ballots import ballot_ranking
from ranker.schemas import BACKUP_SCHEMA_VERSION, BackupModel, vote_ids

# 백업에 그대로 들어가는 상태. 평점 모형은 관측에서 다시 계산합니다.
_BACKUP_KEYS = (
    "settings",
    "criteria",
    "items",
    "next_item_id",
    "observations",
    "exposures",
)


class InvalidSessionDataError(ValueError):
    """저장된 데이터나 백업을 현재 형식으로 읽을 수 없습니다."""


def dumps(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )


def export_payload(data: dict, history: list[dict]) -> dict:
    return {
        "schema_version": BACKUP_SCHEMA_VERSION,
        **{key: data[key] for key in _BACKUP_KEYS},
        "history": history,
    }


def parse_import(raw: str) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """백업 형식 4를 검증하고 (현재 상태, 투표 기록)을 반환합니다."""

    def reject_constant(value: str):
        raise InvalidSessionDataError("백업 파일에 올바르지 않은 숫자가 있습니다.")

    def unique_fields(fields):
        obj = dict(fields)
        if len(obj) != len(fields):
            raise InvalidSessionDataError("백업 파일에 중복된 필드가 있습니다.")
        return obj

    try:
        parsed = json.loads(
            raw, parse_constant=reject_constant, object_pairs_hook=unique_fields
        )
    except RecursionError as exc:
        raise InvalidSessionDataError("백업 파일의 중첩이 너무 깊습니다.") from exc
    if (
        not isinstance(parsed, dict)
        or parsed.get("schema_version") != BACKUP_SCHEMA_VERSION
    ):
        raise InvalidSessionDataError(
            f"형식 {BACKUP_SCHEMA_VERSION} 백업 파일만 불러올 수 있습니다."
        )
    model = BackupModel.model_validate(parsed)
    del parsed
    dumped = model.model_dump(mode="python")
    del model
    data = {key: dumped[key] for key in _BACKUP_KEYS}
    for rows in data["observations"].values():
        rows.sort(key=lambda row: row["groups"])
    history = dumped["history"]
    if len({e["id"] for e in history}) != len(history):
        raise InvalidSessionDataError("백업 파일의 투표 내역이 올바르지 않습니다.")
    history.sort(key=lambda e: e["id"])

    item_ids = {item["id"] for item in data["items"]}
    criterion_keys = {c["key"] for c in data["criteria"]}
    active_counts: Counter = Counter()
    active_skips: Counter = Counter()
    active_item_ballots: Counter = Counter()
    for event in history:
        payload = event["payload"]
        ids = vote_ids(payload)
        if max(ids) >= data["next_item_id"]:
            raise InvalidSessionDataError(
                "투표 내역의 항목 ID는 next_item_id보다 작아야 합니다."
            )
        if event["archived"]:
            continue
        if not set(ids) <= item_ids or set(payload["votes"]) != criterion_keys:
            raise InvalidSessionDataError("백업 파일의 투표 내역이 올바르지 않습니다.")
        if event["undone"]:
            continue
        answered = False
        for key, vote in payload["votes"].items():
            ranking = ballot_ranking(ids, vote)
            if ranking is not None:
                active_counts[key, ranking] += 1
                answered = True
            else:
                active_skips[key] += 1
        if answered:
            active_item_ballots.update(ids)
    # 취소 가능한 기록이 보존된 관측보다 많으면 취소가 관측을 음수로 만듭니다.
    available = {
        (key, row["groups"]): row["count"]
        for key, rows in data["observations"].items()
        for row in rows
    }
    if (
        any(count > available.get(choice, 0) for choice, count in active_counts.items())
        or any(
            count + sum(row["count"] for row in data["observations"].get(key, ()))
            > data["exposures"].get(key, 0)
            for key, count in active_skips.items()
        )
        or any(
            active_item_ballots[item["id"]] > item["matches_played"]
            for item in data["items"]
        )
    ):
        raise InvalidSessionDataError("백업 파일의 투표 내역이 올바르지 않습니다.")
    return data, history


def preview_import(raw: str) -> dict[str, int]:
    data, history = parse_import(raw)
    return {
        "items": len(data["items"]),
        "criteria": len(data["criteria"]),
        "history": len(history),
    }
