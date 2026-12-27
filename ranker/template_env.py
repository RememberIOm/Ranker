from pathlib import Path

from fastapi.templating import Jinja2Templates

from ranker.schemas import (
    CRITERION_COLORS,
    MAX_BOARD_NAME_LENGTH,
    MAX_LABEL_LENGTH,
    MAX_NAME_LENGTH,
)
from ranker.services import MIN_EVALUATIONS, TOP_RANK, under_evaluated

PACKAGE_DIR = Path(__file__).resolve().parent
templates = Jinja2Templates(directory=PACKAGE_DIR / "templates")
templates.env.globals.update(
    CRITERION_COLORS=tuple(CRITERION_COLORS),
    MAX_BOARD_NAME_LENGTH=MAX_BOARD_NAME_LENGTH,
    MAX_NAME_LENGTH=MAX_NAME_LENGTH,
    MAX_LABEL_LENGTH=MAX_LABEL_LENGTH,
    MIN_EVALUATIONS=MIN_EVALUATIONS,
    TOP_RANK=TOP_RANK,
    under_evaluated=under_evaluated,
)
