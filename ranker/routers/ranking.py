"""원점수 정렬과 필터를 제공하는 랭킹 화면."""

import asyncio
import math
from typing import Annotated, Any

from fastapi import APIRouter, Query, Request
from fastapi.responses import HTMLResponse

from ranker.deps import StoreDep
from ranker.schemas import CRITERION_COLORS, MAX_NAME_LENGTH
from ranker.services import (
    TOP_RANK,
    display_rating,
    display_uncertainty,
    rank_uncertainty,
    ranked_items,
    under_evaluated,
)
from ranker.store import DataStore
from ranker.template_env import templates

router = APIRouter(prefix="/ranking", tags=["ranking"])


def _display_rows(
    store: DataStore,
    sort_by: str,
    ranked: list[tuple[dict, float, int]],
    query: str,
    filter_mode: str,
) -> list[dict[str, Any]]:
    """전체 순위를 유지하면서 화면에 남는 항목만 표시 점수로 변환합니다."""
    rows = []
    criterion_key = sort_by.removeprefix("criterion:")
    for item, total, rank in ranked:
        if filter_mode == "top" and rank > TOP_RANK:
            break
        if query and query not in item["name"].casefold():
            continue
        uncertain = under_evaluated(item)
        if filter_mode == "uncertain" and not uncertain:
            continue
        displayed = display_rating(store, total)
        scores = {
            c["key"]: {
                "rating": display_rating(store, item["mu"][c["key"]]),
                "sigma": display_uncertainty(store, item["sigma_sq"][c["key"]]),
            }
            for c in store.criteria
        }
        rows.append(
            {
                "id": item["id"],
                "name": item["name"],
                "matches": item["matches_played"],
                "scores": scores,
                "total": displayed,
                "rank": rank,
                "sort_score": displayed
                if sort_by == "total"
                else scores[criterion_key]["rating"],
                "under_evaluated": uncertain,
            }
        )
    return rows


def histogram(scores: list[float]) -> dict[str, list]:
    """최대 20개 구간으로 표시해 점수 범위에 비례한 메모리 증가를 막습니다."""
    if not scores:
        return {"labels": [], "counts": []}
    low, high = min(scores), max(scores)
    width = max(1.0, math.ceil((high - low + 1) / 20))
    count = min(20, int((high - low) // width) + 1)
    counts = [0] * count
    for score in scores:
        counts[min(count - 1, int((score - low) // width))] += 1
    return {
        "labels": [
            f"{low + i * width:,.1f}–{low + (i + 1) * width:,.1f}" for i in range(count)
        ],
        "counts": counts,
    }


@router.get("", response_class=HTMLResponse)
async def get_ranking(
    request: Request,
    store: StoreDep,
    sort_by: str = "total",
    q: str = "",
    filter_mode: Annotated[str, Query(alias="filter")] = "all",
) -> HTMLResponse:
    selected = next(
        (c for c in store.criteria if sort_by == "criterion:" + c["key"]), None
    )
    if selected is None:
        sort_by = "total"
    if filter_mode not in {"all", "uncertain", "top"}:
        filter_mode = "all"
    q = q.strip()[:MAX_NAME_LENGTH]
    order = ranked_items(store, sort_by)
    ranked = _display_rows(store, sort_by, order, q.casefold(), filter_mode)
    uncertainty = None
    if ranked:
        uncertainty = await asyncio.to_thread(
            rank_uncertainty, store, sort_by, [item["id"] for item, _, _ in order]
        )
        if uncertainty:
            for row in ranked:
                row["rank_interval"] = uncertainty["intervals"][row["id"]]
    return templates.TemplateResponse(
        request,
        "ranking.html",
        {
            "items": ranked,
            "snapshot": store.snapshot,
            "criteria": store.criteria,
            "sort_by": sort_by,
            "q": q,
            "filter": filter_mode,
            "total_items": len(order),
            "adjacent_confidence": uncertainty and uncertainty["adjacent_confidence"],
            "chart_data": {
                **histogram([r["sort_score"] for r in ranked]),
                "category": selected["label"] if selected else "종합 점수",
                "color": (
                    CRITERION_COLORS[selected["color"]] if selected else "#7c3aed"
                ),
            },
        },
    )
