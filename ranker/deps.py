"""FastAPI 의존성: 세션 쿠키로 연 랭킹, 공통 오류 응답, 백업 업로드 읽기."""

import re
from typing import Annotated

from fastapi import Cookie, Depends, Form, Request, UploadFile
from fastapi.responses import JSONResponse, Response

from ranker import database
from ranker.schemas import BACKUP_SCHEMA_VERSION, MAX_BACKUP_BYTES
from ranker.store import DataStore, InvalidSessionDataError, open_store
from ranker.template_env import templates

_SESSION_ID_RE = re.compile(r"[0-9a-f]{32}")


def is_htmx(request: Request) -> bool:
    return request.headers.get("HX-Request") == "true"


def wants_json(request: Request) -> bool:
    """HTMX와 스크립트 요청은 JSON, 일반 폼 제출과 페이지 이동은 HTML로 답합니다."""
    return is_htmx(request) or request.headers.get("content-type", "").startswith(
        "application/json"
    )


def error_response(
    request: Request,
    status: int,
    message: str,
    *,
    back_url: str | None = None,
) -> Response:
    if wants_json(request):
        return JSONResponse({"detail": message}, status_code=status)
    context: dict[str, str] = {"message": message}
    if back_url is not None:
        context["back_url"] = back_url
    return templates.TemplateResponse(
        request, "error.html", context, status_code=status
    )


class RequiresSessionException(Exception):
    """세션이 없거나 읽을 수 없습니다. main.py의 핸들러가 / 로 보냅니다."""


class UploadTooLargeError(ValueError):
    """백업 파일이 한도를 넘습니다."""


async def get_active_session_id(request: Request) -> str | None:
    """스냅샷을 전부 읽지 않고 쿠키의 랭킹이 유효한지만 확인합니다."""
    session_id = request.cookies.get("session_id")
    if not session_id or not _SESSION_ID_RE.fullmatch(session_id):
        return None
    if not await database.session_exists(session_id):
        return None
    request.state.session_id = session_id
    return session_id


async def require_store(
    request: Request,
    session_id: Annotated[str | None, Cookie()] = None,
) -> DataStore:
    """없는 랭킹은 첫 화면으로 보내고, 저장 데이터 오류는 사용자에게 알립니다."""
    if not session_id or not _SESSION_ID_RE.fullmatch(session_id):
        raise RequiresSessionException()
    store = await open_store(session_id)
    if store is None:
        raise RequiresSessionException()
    request.state.session_id = session_id
    return store


StoreDep = Annotated[DataStore, Depends(require_store)]


async def require_snapshot(
    store: StoreDep, snapshot: Annotated[str, Form()]
) -> DataStore:
    store.pin_snapshot(snapshot)
    return store


FormStoreDep = Annotated[DataStore, Depends(require_snapshot)]


async def read_backup_upload(file: UploadFile) -> str:
    """UTF-8 백업 파일을 한도 안에서 읽습니다."""
    raw = await file.read(MAX_BACKUP_BYTES + 1)
    if len(raw) > MAX_BACKUP_BYTES:
        raise UploadTooLargeError(
            f"{MAX_BACKUP_BYTES / 2**20:g}MiB 이하의 백업 파일만 불러올 수 있습니다."
        )
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise InvalidSessionDataError("올바른 JSON 파일(UTF-8)이 아닙니다.") from exc


def import_error_message(exc: Exception) -> str:
    """검증 실패 원인 중 사용자가 고칠 수 있는 설명만 보여줍니다."""
    if isinstance(exc, InvalidSessionDataError):
        return str(exc)
    return f"백업 파일을 읽을 수 없습니다. Ranker에서 받은 백업 파일(형식 {BACKUP_SCHEMA_VERSION})인지 확인하세요."
