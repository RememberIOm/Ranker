"""관리 화면: 항목 추가·편집·삭제, 평가 기준, 설정, 백업 내보내기와 불러오기."""

import json
import uuid
from typing import Annotated

from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from pydantic import ValidationError

from ranker.deps import (
    FormStoreDep,
    StoreDep,
    UploadTooLargeError,
    error_response,
    import_error_message,
    is_htmx,
    read_backup_upload,
)
from ranker.schemas import (
    MAX_CRITERIA,
    CriterionModel,
    safe_relative_path,
)
from ranker.store import DataStore
from ranker.template_env import templates

router = APIRouter(prefix="/manage", tags=["manage"])


def _safe_redirect(url: str, fallback: str) -> str:
    """외부 URL로의 오픈 리다이렉트를 막습니다."""
    try:
        return safe_relative_path(url) or fallback
    except ValueError:
        return fallback


_VALID_TABS = frozenset({"items", "criteria", "settings", "data"})


def _sorted_items(store: DataStore) -> list:
    return sorted(store.items, key=lambda x: x["name"])


def _toast(response: Response, message: str, toast_type: str = "success") -> Response:
    """HX-Trigger 헤더로 app.js의 토스트를 띄웁니다."""
    response.headers["HX-Trigger"] = json.dumps(
        {"showToast": {"message": message, "type": toast_type}}
    )
    return response


def _item_list_response(
    request: Request, store: DataStore, redirect_url: str = "/manage?tab=items"
) -> Response:
    """HTMX면 항목 목록 조각을, 폼 제출이면 관리 화면으로 돌려보냅니다."""
    if is_htmx(request):
        return templates.TemplateResponse(
            request,
            "partials/manage_item_list.html",
            {
                "items": _sorted_items(store),
                "criteria": store.criteria,
                "snapshot": store.snapshot,
                "update_counts": True,
            },
        )
    return RedirectResponse(
        url=_safe_redirect(redirect_url, "/manage?tab=items"), status_code=303
    )


@router.get("", response_class=HTMLResponse)
async def manage_page(
    request: Request, store: StoreDep, tab: str = "items"
) -> HTMLResponse:
    if tab not in _VALID_TABS:
        tab = "items"

    ctx = {
        "items": _sorted_items(store) if tab == "items" else store.items,
        "snapshot": store.snapshot,
        "criteria": store.criteria,
        "settings": store.settings,
        "tab": tab,
    }

    return templates.TemplateResponse(request, "manage.html", ctx)


# --- Items ---


@router.post("/add")
async def add_item(
    request: Request, name: Annotated[str, Form()], store: FormStoreDep
) -> Response:
    await store.add_items([name])
    return _item_list_response(request, store)


@router.post("/add-bulk")
async def add_items_bulk(
    request: Request, names: Annotated[str, Form()], store: FormStoreDep
) -> Response:
    """줄바꿈으로 구분된 이름 목록을 한번에 추가합니다."""
    await store.add_items(names.splitlines())
    return _item_list_response(request, store)


@router.post("/delete")
async def delete_item(
    request: Request,
    item_id: Annotated[int, Form()],
    store: FormStoreDep,
    redirect_url: Annotated[str, Form()] = "/manage?tab=items",
) -> Response:
    await store.delete_item(item_id)
    return _item_list_response(request, store, redirect_url)


@router.post("/edit")
async def edit_item(
    request: Request,
    item_id: Annotated[int, Form()],
    new_name: Annotated[str, Form()],
    store: FormStoreDep,
    redirect_url: Annotated[str, Form()] = "/manage?tab=items",
) -> Response:
    await store.rename_item(item_id, new_name)
    return _item_list_response(request, store, redirect_url)


# --- Criteria ---


@router.post("/criteria")
async def update_criteria(request: Request, store: FormStoreDep) -> Response:
    """평가 기준을 폼 데이터로 일괄 교체합니다. key가 비어있으면 자동 생성합니다."""

    form = await request.form()
    columns = [form.getlist(field) for field in ("key", "label", "color", "weight")]
    if len(columns[0]) > MAX_CRITERIA:
        return error_response(
            request,
            400,
            f"평가 기준은 최대 {MAX_CRITERIA}개까지 만들 수 있습니다.",
            back_url="/manage?tab=criteria",
        )

    new_criteria = []
    used = set()
    try:
        for key, label, color, weight in zip(*columns, strict=True):
            # 새 기준의 식별자는 이름이나 과거 기준이 사용한 키와 독립적입니다.
            criterion = CriterionModel(
                key=key or uuid.uuid4().hex, label=label, color=color, weight=weight
            )
            if criterion.key in used:
                return error_response(
                    request,
                    400,
                    "같은 기준이 두 번 들어 있습니다. 새로고침한 뒤 다시 저장하세요.",
                    back_url="/manage?tab=criteria",
                )
            used.add(criterion.key)
            new_criteria.append(criterion.model_dump())
    except ValueError:
        return error_response(
            request,
            400,
            "평가 기준을 저장하지 못했습니다. 이름과 가중치를 확인하세요.",
            back_url="/manage?tab=criteria",
        )

    await store.set_criteria(new_criteria)

    if is_htmx(request):
        response = templates.TemplateResponse(
            request,
            "partials/manage_criteria_form.html",
            {
                "criteria": store.criteria,
                "items": store.items,
                "snapshot": store.snapshot,
                "update_counts": True,
            },
        )
        return _toast(response, "평가 기준을 저장했습니다.")
    return RedirectResponse(url="/manage?tab=criteria", status_code=303)


# --- Settings ---


_NUMERIC_SETTINGS_FIELDS = (
    "initial_sigma",
    "display_center",
    "display_scale",
    "result_skip_seconds",
)


@router.post("/settings")
async def update_settings(request: Request, store: FormStoreDep) -> Response:
    form = await request.form()

    # 형변환·범위 검증은 SettingsModel에 위임 — 잘못된 값은 400으로 응답
    patch: dict = {key: form[key] for key in _NUMERIC_SETTINGS_FIELDS if form.get(key)}
    patch["result_auto_skip"] = "result_auto_skip" in form
    patch["blind_mode"] = "blind_mode" in form
    if "battle_mode" in form:
        patch["battle_mode"] = form["battle_mode"]

    try:
        await store.update_settings(patch)
    except ValidationError:
        return error_response(
            request,
            400,
            "설정값이 올바르지 않습니다. 입력 범위를 확인하세요.",
            back_url="/manage?tab=settings",
        )

    if is_htmx(request):
        return _toast(
            templates.TemplateResponse(
                request,
                "partials/snapshot.html",
                {"snapshot": store.snapshot, "field_id": "settings", "swap": True},
            ),
            "설정을 저장했습니다.",
        )
    return RedirectResponse(url="/manage?tab=settings", status_code=303)


# --- Import / Export ---


@router.get("/export")
async def export_data(store: StoreDep) -> Response:
    return Response(
        content=await store.export_json(),
        media_type="application/json",
        headers={"Content-Disposition": "attachment; filename=ranker_data.json"},
    )


@router.post("/import")
async def import_data(
    request: Request,
    file: Annotated[UploadFile, File()],
    store: FormStoreDep,
) -> Response:
    """백업을 검증해 서버에 잠시 보관하고, 교체될 내용을 먼저 보여줍니다."""
    try:
        preview = await store.stage_import(await read_backup_upload(file))
    except UploadTooLargeError as exc:
        return error_response(
            request,
            413,
            f"{exc} 현재 데이터는 바뀌지 않았습니다.",
            back_url="/manage?tab=data",
        )
    except ValueError as exc:
        return error_response(
            request,
            400,
            f"{import_error_message(exc)} 현재 데이터는 바뀌지 않았습니다.",
            back_url="/manage?tab=data",
        )
    return templates.TemplateResponse(
        request,
        "import_preview.html",
        {
            "preview": preview,
            "current_items": len(store.items),
            "current_criteria": len(store.criteria),
            "current_history": preview["current_history"],
        },
    )


@router.post("/import/confirm")
async def confirm_import(
    store: StoreDep, preview_id: Annotated[str, Form()]
) -> Response:
    await store.apply_staged_import(preview_id)
    return RedirectResponse(url="/manage?tab=data", status_code=303)
