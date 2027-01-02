from functools import lru_cache
from typing import List

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


# 명시적인 기본값 — 운영 환경에서 그대로 쓰면 위험하므로 시작 시 검증한다.
INSECURE_JWT_SECRET = "dev-secret-change-me-not-for-production"
INSECURE_INITIAL_PASSWORD = "1234"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = Field(
        default="postgresql://memo:memo@localhost:5432/memo",
        alias="DATABASE_URL",
    )
    jwt_secret: str = Field(default=INSECURE_JWT_SECRET, alias="JWT_SECRET")
    jwt_algorithm: str = "HS256"
    # 앱을 쓰는 동안에는 클라이언트가 하루에 한 번 토큰을 새로 받아 이 기간이 다시 시작된다
    # (POST /api/auth/renew). 그래서 이 값은 "안 쓰고 둔 기기가 로그인 상태로 남는 기간"이다.
    access_token_expire_minutes: int = 60 * 24 * 7

    upload_dir: str = Field(default="./data/uploads", alias="UPLOAD_DIR")
    cors_origins: str = Field(default="http://localhost:3000", alias="CORS_ORIGINS")

    initial_user_email: str = Field(default="admin@localhost", alias="INITIAL_USER_EMAIL")
    initial_user_password: str = Field(default=INSECURE_INITIAL_PASSWORD, alias="INITIAL_USER_PASSWORD")

    max_upload_mb: int = Field(default=25, alias="MAX_UPLOAD_MB")
    # 녹음과 오디오는 강의 하나가 통째로 들어가게 더 크게 받는다.
    max_audio_mb: int = Field(default=200, alias="MAX_AUDIO_MB")

    # 초대받은 사람 한 명이 올릴 수 있는 첨부의 합. 주인은 한도가 없다.
    member_upload_mb: int = Field(default=500, alias="MEMBER_UPLOAD_MB")

    # AI 입구 (/api/agent, /mcp): AI 연결 하나가 1분에 보낼 수 있는 요청 수와 요청 하나의 본문 길이 상한.
    agent_rate_per_minute: int = Field(default=60, alias="AGENT_RATE_PER_MINUTE")
    agent_max_content_chars: int = Field(default=200_000, alias="AGENT_MAX_CONTENT_CHARS")
    # 밖에서 보이는 주소 (예: https://memo.example.com). 비우면 요청의 Host 와 X-Forwarded-Proto 로 정한다.
    public_base_url: str = Field(default="", alias="PUBLIC_BASE_URL")

    # 오늘 노트를 만드는 시각의 시간대와, 서버가 만들 때가 됐는지 확인하는 간격(초). 0 이면 서버는 만들지 않는다.
    daily_timezone: str = Field(default="Asia/Seoul", alias="DAILY_TIMEZONE")
    daily_check_seconds: int = Field(default=30, alias="DAILY_CHECK_SECONDS")

    # 할 일 알림을 보낼 때가 됐는지 확인하는 간격(초). 0 이면 보내지 않는다 (services/push.py).
    push_check_seconds: int = Field(default=15, alias="PUSH_CHECK_SECONDS")
    # 시험 전용: 애플·구글의 알림 서버 대신 쓸 가짜 서버 주소. 운영에서는 비워 둔다.
    push_test_base: str = Field(default="", alias="PUSH_TEST_BASE")

    # 시험 전용: 구글 대신 쓸 가짜 서버 주소. 운영에서는 비워 둔다.
    google_test_base: str = Field(default="", alias="GOOGLE_TEST_BASE")

    # APP_ENV=production 일 때만 안전 검증을 강제한다.
    app_env: str = Field(default="development", alias="APP_ENV")

    @property
    def cors_origin_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_production(self) -> bool:
        return self.app_env.lower() in {"production", "prod"}


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()


def assert_production_safe() -> None:
    """프로덕션 환경에서 약한 기본값이 그대로 노출되는 사고를 방지한다.

    APP_ENV=production 일 때만 강제하므로 개발/테스트 환경엔 영향이 없다.
    """
    if not settings.is_production:
        return
    problems: list[str] = []
    if settings.jwt_secret == INSECURE_JWT_SECRET or len(settings.jwt_secret) < 32:
        problems.append(
            "JWT_SECRET 이 비어 있거나 기본값/너무 짧음. 32자 이상의 랜덤 문자열로 설정해야 합니다."
        )
    if settings.initial_user_password == INSECURE_INITIAL_PASSWORD:
        problems.append(
            "INITIAL_USER_PASSWORD 가 기본값입니다. 첫 배포 전에 강력한 비밀번호로 바꾸세요."
        )
    if "*" in settings.cors_origins:
        problems.append("CORS_ORIGINS 에 와일드카드(*)가 포함되어 있습니다.")
    if problems:
        raise RuntimeError(
            "프로덕션 환경 설정 오류:\n  - " + "\n  - ".join(problems)
        )
