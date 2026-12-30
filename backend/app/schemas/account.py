from pydantic import BaseModel, ConfigDict, Field


class RegisterRequest(BaseModel):
    login_email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=12, max_length=256)


class LoginRequest(BaseModel):
    login_email: str = Field(min_length=3, max_length=254)
    password: str = Field(min_length=1, max_length=256)


class AccountUpdate(BaseModel):
    login_email: str = Field(min_length=3, max_length=254)
    name: str = Field(default="", max_length=120)
    preferred_name: str = Field(default="", max_length=120)
    email: str = Field(default="", max_length=254)
    profile_picture: str = Field(default="", max_length=3_000_000)
    occupation: str = Field(default="", max_length=160)
    organization: str = Field(default="", max_length=160)
    time_zone: str = Field(default="UTC", max_length=80)
    date_format: str = Field(default="local", max_length=24)
    notification_preferences: dict[str, bool] = Field(
        default_factory=lambda: {"product_updates": True, "security_alerts": True}
    )


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=12, max_length=256)


class AccountDeleteRequest(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    confirmation: str = Field(min_length=1, max_length=32)


class SessionRevokeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

