"""저장 데이터, 백업, 요청 본문의 형식과 한도."""

from collections.abc import Mapping
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from ranker.ballots import MAX_ID, ballot_ranking, canonical_ranking
from ranker.rating_engine import (
    ALGORITHM_VERSION,
    MAX_ITEMS,
)

BACKUP_SCHEMA_VERSION = 4
MAX_CRITERIA = 64
MAX_CRITERION_KEY_LENGTH = 100
MAX_NAME_LENGTH = 500
MAX_LABEL_LENGTH = 200
MAX_BOARD_NAME_LENGTH = 100
MAX_BACKUP_BYTES = 64 * 1024 * 1024
MAX_HISTORY_EVENTS = 100_000

CRITERION_COLORS = frozendict(
    red="#ef4444",
    orange="#f97316",
    yellow="#eab308",
    green="#22c55e",
    teal="#14b8a6",
    cyan="#06b6d4",
    blue="#3b82f6",
    indigo="#6366f1",
    purple="#a855f7",
    pink="#ec4899",
    gray="#71717a",
)

CriterionColor = Literal[
    "red",
    "orange",
    "yellow",
    "green",
    "teal",
    "cyan",
    "blue",
    "indigo",
    "purple",
    "pink",
    "gray",
]


VoteChoice = Literal["1", "2", "draw", "skip"]
ThreeWayRole = Literal["best", "worst", "tied"]


def vote_ids(payload: Mapping[str, Any]) -> list[int]:
    """대결 라운드나 투표 기록에 나온 항목 ID를 순서대로 돌려줍니다."""
    return [
        payload[key]
        for key in ("item1_id", "item2_id", "item3_id")
        if payload.get(key) is not None
    ]


def safe_relative_path(value: str | None) -> str | None:
    """오픈 리다이렉트 방지 — 같은 사이트의 절대 경로만 허용합니다."""
    if value in (None, ""):
        return None
    if (
        value.startswith("/")
        and not value.startswith("//")
        and "\\" not in value
        and not any(ord(c) < 32 for c in value)
    ):
        return value
    raise ValueError("redirect_to는 안전한 상대 경로여야 합니다.")


SafeRedirect = Annotated[str | None, AfterValidator(safe_relative_path)]


class SettingsModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    initial_sigma: float = Field(default=2.0, ge=0.1, le=10.0)
    display_center: float = Field(default=1200.0, ge=0.0, le=100_000.0)
    display_scale: float = Field(default=173.72, gt=0.0, le=10_000.0)
    battle_mode: Literal["2way", "3way"] = "2way"
    blind_mode: bool = True
    result_auto_skip: bool = False
    result_skip_seconds: float = Field(default=3.0, ge=0.5, le=60.0)


class CriterionModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    key: str = Field(
        min_length=1, max_length=MAX_CRITERION_KEY_LENGTH, pattern=r"^[a-z0-9_]+$"
    )
    label: str = Field(min_length=1, max_length=MAX_LABEL_LENGTH)
    color: CriterionColor = "gray"
    weight: float = Field(default=1.0, gt=0.0, le=1_000_000)
    battles: int = Field(default=0, ge=0, le=MAX_ID)
    draws: int = Field(default=0, ge=0, le=MAX_ID)

    @model_validator(mode="after")
    def validate_counters(self) -> CriterionModel:
        if self.draws > self.battles:
            raise ValueError("무승부 수는 비교 수를 넘을 수 없습니다.")
        return self

    @field_validator("key", "label", "color")
    @classmethod
    def strip_text(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("빈 문자열은 허용되지 않습니다.")
        return stripped


def _default_criteria() -> list[CriterionModel]:
    return [
        CriterionModel(key="story", label="스토리", color="blue", weight=1.2),
        CriterionModel(key="visual", label="작화", color="purple", weight=1.0),
        CriterionModel(key="ost", label="OST", color="pink", weight=0.8),
        CriterionModel(key="voice", label="성우", color="green", weight=0.8),
        CriterionModel(key="char", label="캐릭터", color="indigo", weight=1.0),
        CriterionModel(key="fun", label="재미", color="red", weight=1.2),
    ]


class ItemModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: int = Field(ge=1, le=MAX_ID)
    name: str = Field(min_length=1, max_length=MAX_NAME_LENGTH)
    mu: dict[str, Annotated[float, Field(ge=-1_000_000, le=1_000_000)]] = Field(
        default_factory=dict
    )
    sigma_sq: dict[str, Annotated[float, Field(gt=0.0, le=1_000_000)]] = Field(
        default_factory=dict
    )
    matches_played: int = Field(default=0, ge=0, le=MAX_ID)
    criterion_matches: dict[str, Annotated[int, Field(ge=0, le=MAX_ID)]] = Field(
        default_factory=dict
    )

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("item name은 비어 있을 수 없습니다.")
        return stripped


class ActiveRoundModel(BaseModel):
    """진행 중인 배틀 라운드 — DB에 영속화하여 VM 재시작 후에도 투표 가능."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    token: str = Field(min_length=16, max_length=255)
    item1_id: int = Field(ge=1, le=MAX_ID)
    item2_id: int = Field(ge=1, le=MAX_ID)
    item3_id: int | None = Field(default=None, ge=1, le=MAX_ID)
    issued_at: float = Field(ge=0.0)

    @model_validator(mode="after")
    def validate_distinct_items(self) -> ActiveRoundModel:
        ids = [self.item1_id, self.item2_id]
        if self.item3_id is not None:
            ids.append(self.item3_id)
        if len(set(ids)) != len(ids):
            raise ValueError("active_round의 항목 ID는 모두 달라야 합니다.")
        return self


class ObservationModel(BaseModel):
    """An unordered count of one complete ranking response, including tied groups."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    groups: tuple[tuple[int, ...], ...]
    count: int = Field(ge=1, le=MAX_ID)

    @field_validator("groups")
    @classmethod
    def validate_groups(cls, groups):
        return canonical_ranking(groups)


class PosteriorModel(BaseModel):
    """Database cache of the MAP location, rebuilt from observations on import."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    algorithm_version: str
    item_ids: list[int]
    location: list[float]
    prior_variance: float = Field(ge=0.01, le=100)

    @field_validator("algorithm_version")
    @classmethod
    def validate_algorithm_version(cls, value: str) -> str:
        if value != ALGORITHM_VERSION:
            raise ValueError(f"지원하지 않는 평점 모형 버전입니다: {value}")
        return value

    @model_validator(mode="after")
    def validate_shape(self):
        n = len(self.item_ids) + 2
        if len(self.location) != n or len(set(self.item_ids)) != n - 2:
            raise ValueError("평점 모형의 차원이 올바르지 않습니다.")
        return self


class _CoreSessionModel(BaseModel):
    """백업과 저장 상태가 공유하는 핵심 랭킹 데이터."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    settings: SettingsModel = Field(default_factory=SettingsModel)
    criteria: list[CriterionModel] = Field(
        default_factory=_default_criteria, max_length=MAX_CRITERIA
    )
    items: list[ItemModel] = Field(default_factory=list, max_length=MAX_ITEMS)
    observations: dict[str, list[ObservationModel]] = Field(default_factory=dict)
    exposures: dict[str, Annotated[int, Field(ge=0, le=MAX_ID)]] = Field(
        default_factory=dict
    )
    # Item IDs are never reused, even for items deleted before any vote.
    next_item_id: int = Field(default=1, ge=1, le=MAX_ID)

    @model_validator(mode="after")
    def validate_consistency(self) -> _CoreSessionModel:
        criterion_keys = [criterion.key for criterion in self.criteria]
        if len(set(criterion_keys)) != len(criterion_keys):
            raise ValueError("criteria.key는 중복될 수 없습니다.")

        allowed_keys = set(criterion_keys)
        for mapping in (self.observations, self.exposures):
            if set(mapping) - allowed_keys:
                raise ValueError("모형 데이터에 없는 평가 기준이 포함되어 있습니다.")
        for key, observations in self.observations.items():
            groups = [observation.groups for observation in observations]
            if len(set(groups)) != len(groups):
                raise ValueError("같은 순위 응답은 하나의 관측 수로 합쳐야 합니다.")
            if sum(o.count for o in observations) > self.exposures.get(key, 0):
                raise ValueError("응답 수는 대결 노출 수를 넘을 수 없습니다.")
        item_ids: set[int] = set()

        for item in self.items:
            if item.id in item_ids:
                raise ValueError(f"중복된 item id가 있습니다: {item.id}")
            item_ids.add(item.id)

            for field_name in ("mu", "sigma_sq", "criterion_matches"):
                keys = set(getattr(item, field_name))
                missing = allowed_keys - keys
                unknown = keys - allowed_keys
                if missing:
                    raise ValueError(
                        f"item {item.id}에 누락된 {field_name} key가 있습니다: {sorted(missing)}"
                    )
                if unknown:
                    raise ValueError(
                        f"item {item.id}에 정의되지 않은 {field_name} key가 있습니다: {sorted(unknown)}"
                    )

        # 각 기준은 삭제된 상대와 새 항목까지 한 행렬에서 적합할 수 있어야 합니다.
        largest_id = max(item_ids, default=0)
        for rows in self.observations.values():
            seen = {*group for row in rows for group in row.groups}
            if len(item_ids | seen) > MAX_ITEMS:
                raise ValueError(
                    f"기준별로 현재 항목과 삭제된 대결 상대를 합쳐 {MAX_ITEMS:,}개까지 저장할 수 있습니다."
                )
            largest_id = max(largest_id, max(seen, default=0))
        if self.next_item_id <= largest_id:
            raise ValueError("next_item_id는 사용된 항목 ID보다 커야 합니다.")
        return self


class SessionDataModel(_CoreSessionModel):
    active_round: ActiveRoundModel | None = None
    posteriors: dict[str, PosteriorModel] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_posteriors(self) -> SessionDataModel:
        allowed_keys = {criterion.key for criterion in self.criteria}
        if set(self.posteriors) - allowed_keys:
            raise ValueError("모형 데이터에 없는 평가 기준이 포함되어 있습니다.")
        return self


class BattleVoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    item1_id: int = Field(ge=1, le=MAX_ID)
    item2_id: int = Field(ge=1, le=MAX_ID)
    round_token: str = Field(min_length=16, max_length=255)
    votes: dict[str, VoteChoice] = Field(min_length=1)
    redirect_to: SafeRedirect = None

    @model_validator(mode="after")
    def validate_item_pair(self) -> BattleVoteRequest:
        if self.item1_id == self.item2_id:
            raise ValueError("같은 항목끼리는 대결할 수 없습니다.")
        return self


# --- 3-way Battle ---


class ThreeWayBattleVoteRequest(BaseModel):
    """3-way 배틀 투표 요청 — 기준별 best/worst 선택."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    item1_id: int = Field(ge=1, le=MAX_ID)
    item2_id: int = Field(ge=1, le=MAX_ID)
    item3_id: int = Field(ge=1, le=MAX_ID)
    round_token: str = Field(min_length=16, max_length=255)
    votes: dict[str, dict[str, ThreeWayRole] | Literal["skip"]] = Field(min_length=1)
    redirect_to: SafeRedirect = None

    @model_validator(mode="after")
    def validate_item_triple(self) -> ThreeWayBattleVoteRequest:
        ids = {self.item1_id, self.item2_id, self.item3_id}
        if len(ids) != 3:
            raise ValueError("3-way 대결에는 서로 다른 3개 항목이 필요합니다.")
        return self


class VotePayloadModel(BaseModel):
    """One submitted ballot: the compared items and every criterion's answer."""

    model_config = ConfigDict(extra="forbid")

    item1_id: int = Field(ge=1, le=MAX_ID)
    item2_id: int = Field(ge=1, le=MAX_ID)
    item3_id: int | None = Field(default=None, ge=1, le=MAX_ID)
    votes: dict[str, VoteChoice | dict[str, ThreeWayRole]] = Field(min_length=1)

    @property
    def ids(self) -> list[int]:
        ids = [self.item1_id, self.item2_id]
        return ids if self.item3_id is None else [*ids, self.item3_id]

    @model_validator(mode="after")
    def validate_ballots(self) -> VotePayloadModel:
        ids = self.ids
        for vote in self.votes.values():
            ballot_ranking(ids, vote)
        return self


class VoteEventModel(BaseModel):
    """A vote history entry, with names and labels as they were at vote time."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: int = Field(ge=1, le=MAX_ID)
    mode: Literal["2way", "3way"]
    created_at: float = Field(ge=0, le=253_402_300_799)
    undone: bool = False
    archived: bool = False
    payload: VotePayloadModel
    names: dict[str, Annotated[str, Field(max_length=MAX_NAME_LENGTH)]]
    labels: dict[str, Annotated[str, Field(max_length=MAX_LABEL_LENGTH)]]

    @model_validator(mode="after")
    def validate_shape(self) -> VoteEventModel:
        if (self.mode == "3way") != (self.payload.item3_id is not None):
            raise ValueError("대결 방식과 항목 수가 다릅니다.")
        if set(self.names) != {str(i) for i in self.payload.ids}:
            raise ValueError("투표 기록의 항목 이름이 대결 항목과 다릅니다.")
        if set(self.labels) != set(self.payload.votes):
            raise ValueError("투표 기록의 기준 이름이 투표 기준과 다릅니다.")
        return self


class BackupModel(_CoreSessionModel):
    """Backup format 4. Posteriors are derived and refitted on import."""

    schema_version: Literal[BACKUP_SCHEMA_VERSION]
    settings: SettingsModel
    criteria: list[CriterionModel] = Field(max_length=MAX_CRITERIA)
    items: list[ItemModel] = Field(max_length=MAX_ITEMS)
    next_item_id: int = Field(ge=1, le=MAX_ID)
    observations: dict[str, list[ObservationModel]]
    exposures: dict[str, Annotated[int, Field(ge=0, le=MAX_ID)]]
    history: list[VoteEventModel] = Field(max_length=MAX_HISTORY_EVENTS)
