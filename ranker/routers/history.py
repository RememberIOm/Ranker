"""투표 기록 조회, 취소와 현재 설정으로 다시 계산."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response

from ranker import database
from ranker.deps import FormStoreDep, RequiresSessionException, get_active_session_id
from ranker.schemas import vote_ids
from ranker.store import snapshot_id
from ranker.template_env import templates

router = APIRouter(prefix="/history", tags=["history"])

_ROLES = frozendict(best="최고", worst="최하", tied="동률")


def _summaries(event: dict) -> list[str]:
    """투표 당시의 항목·기준 이름으로 선택을 설명합니다."""
    payload, names, labels = event["payload"], event["names"], event["labels"]
    summaries = []
    for key, vote in payload["votes"].items():
        if vote == "skip":
            choice = "건너뜀"
        elif isinstance(vote, str):
            choice = {
                "1": f"{names[str(payload['item1_id'])]} 승",
                "2": f"{names[str(payload['item2_id'])]} 승",
                "draw": "무승부",
            }[vote]
        else:
            choice = ", ".join(
                f"{names[item_id]} {_ROLES[role]}" for item_id, role in vote.items()
            )
        summaries.append(f"{labels[key]}: {choice}")
    return summaries


@router.get("", response_class=HTMLResponse)
async def history_page(
    request: Request,
    session_id: Annotated[str | None, Depends(get_active_session_id)],
    page: int = 1,
) -> HTMLResponse:
    if session_id is None:
        raise RequiresSessionException()
    result = await database.history_page(session_id, page)
    events = []
    for event in result["events"]:
        dt = datetime.fromtimestamp(event["created_at"], UTC)
        events.append(
            {
                **event,
                "item_names": [
                    event["names"][str(i)] for i in vote_ids(event["payload"])
                ],
                "vote_summary": _summaries(event),
                "created_at": dt.strftime("%Y-%m-%d %H:%M UTC"),
                "created_at_iso": dt.isoformat(),
            }
        )
    return templates.TemplateResponse(
        request,
        "history.html",
        {
            **result,
            "events": events,
            "snapshot": snapshot_id(session_id, result["revision"]),
        },
    )


@router.post("/undo")
async def undo_vote(store: FormStoreDep) -> Response:
    await store.undo_last_vote(store.revision)
    return RedirectResponse("/history", status_code=303)


@router.post("/recalculate")
async def recalculate(store: FormStoreDep) -> Response:
    await store.recalculate_ratings()
    return RedirectResponse("/ranking", status_code=303)


@router.post("/clear")
async def clear_history(store: FormStoreDep) -> Response:
    await store.clear_history()
    return RedirectResponse("/history", status_code=303)
