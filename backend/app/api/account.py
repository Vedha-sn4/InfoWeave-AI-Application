import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.database import get_db
from app.models.account import Account, AccountSession
from app.schemas.account import (
    AccountDeleteRequest,
    AccountUpdate,
    LoginRequest,
    PasswordChangeRequest,
    RegisterRequest,
)


router = APIRouter(prefix="/api/v1", tags=["Account"])
SESSION_LIFETIME = timedelta(days=30)
PASSWORD_ITERATIONS = 310_000
EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _password_hash(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS
    )
    return f"pbkdf2_sha256${salt.hex()}${derived.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    try:
        algorithm, salt_hex, digest_hex = stored_hash.split("$", 2)
        if algorithm != "pbkdf2_sha256":
            return False
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            PASSWORD_ITERATIONS,
        )
        return hmac.compare_digest(derived.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def _account_payload(account: Account) -> dict:
    return {
        "id": account.id,
        "name": account.name,
        "preferred_name": account.preferred_name,
        "email": account.email,
        "login_email": account.login_email,
        "profile_picture": account.profile_picture,
        "occupation": account.occupation,
        "organization": account.organization,
        "time_zone": account.time_zone,
        "date_format": account.date_format,
        "notification_preferences": account.notification_preferences,
        "created_at": account.created_at.isoformat(),
    }


def _issue_session(account: Account, request: Request, db: Session) -> dict:
    token = secrets.token_urlsafe(48)
    now = datetime.now(timezone.utc)
    session = AccountSession(
        id=str(uuid4()),
        user_id=account.id,
        token_hash=hashlib.sha256(token.encode("utf-8")).hexdigest(),
        user_agent=request.headers.get("user-agent", "")[:500],
        created_at=now,
        last_seen_at=now,
        expires_at=now + SESSION_LIFETIME,
    )
    db.add(session)
    db.commit()
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_at": session.expires_at.isoformat(),
        "account": _account_payload(account),
    }


def get_current_session(
    authorization: str | None = Header(default=None),
    db: Session = Depends(get_db),
) -> tuple[Account, AccountSession]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in to manage your account.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = authorization[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Invalid session.")
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    session = db.scalar(
        select(AccountSession).where(AccountSession.token_hash == token_hash)
    )
    if not session:
        raise HTTPException(status_code=401, detail="Invalid or expired session.")
    expiry = session.expires_at
    if expiry.tzinfo is None:
        expiry = expiry.replace(tzinfo=timezone.utc)
    if expiry <= datetime.now(timezone.utc):
        db.delete(session)
        db.commit()
        raise HTTPException(status_code=401, detail="Your session has expired.")
    account = db.get(Account, session.user_id)
    if not account:
        db.delete(session)
        db.commit()
        raise HTTPException(status_code=401, detail="Account no longer exists.")
    session.last_seen_at = datetime.now(timezone.utc)
    db.commit()
    return account, session


def _validate_email(email: str) -> str:
    normalized = email.strip().lower()
    if not EMAIL_PATTERN.fullmatch(normalized):
        raise HTTPException(status_code=422, detail="Enter a valid email address.")
    return normalized


@router.post("/auth/register", status_code=201)
def register(
    data: RegisterRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    login_email = _validate_email(data.login_email)
    account = Account(
        id=str(uuid4()),
        login_email=login_email,
        password_hash=_password_hash(data.password),
    )
    db.add(account)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status_code=409, detail="An account with this email already exists.") from error
    return _issue_session(account, request, db)


@router.post("/auth/login")
def login(
    data: LoginRequest,
    request: Request,
    db: Session = Depends(get_db),
):
    login_email = _validate_email(data.login_email)
    account = db.scalar(
        select(Account).where(Account.login_email == login_email)
    )
    if not account or not _verify_password(data.password, account.password_hash):
        raise HTTPException(status_code=401, detail="Email or password is incorrect.")
    return _issue_session(account, request, db)


@router.get("/account")
def read_account(
    current: tuple[Account, AccountSession] = Depends(get_current_session),
):
    return {"account": _account_payload(current[0])}


@router.patch("/account")
def update_account(
    data: AccountUpdate,
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    account = current[0]
    account.login_email = _validate_email(data.login_email)
    if data.email.strip() and not EMAIL_PATTERN.fullmatch(data.email.strip()):
        raise HTTPException(status_code=422, detail="Enter a valid contact email address.")
    image = data.profile_picture.strip()
    if image and not (
        image.startswith("https://")
        or image.startswith("data:image/png;base64,")
        or image.startswith("data:image/jpeg;base64,")
        or image.startswith("data:image/webp;base64,")
    ):
        raise HTTPException(
            status_code=422,
            detail="Profile picture must be an HTTPS URL or a PNG, JPEG, or WebP image.",
        )
    account.name = data.name.strip()
    account.preferred_name = data.preferred_name.strip()
    account.email = data.email.strip()
    account.profile_picture = image
    account.occupation = data.occupation.strip()
    account.organization = data.organization.strip()
    account.time_zone = data.time_zone.strip() or "UTC"
    account.date_format = data.date_format
    account.notification_preferences = data.notification_preferences
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="An account with this login email already exists.",
        ) from error
    return {"account": _account_payload(account)}


@router.post("/account/password")
def change_password(
    data: PasswordChangeRequest,
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    account, active_session = current
    if not _verify_password(data.current_password, account.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    if data.current_password == data.new_password:
        raise HTTPException(status_code=422, detail="Choose a new password different from the current one.")
    account.password_hash = _password_hash(data.new_password)
    db.query(AccountSession).filter(
        AccountSession.user_id == account.id,
        AccountSession.id != active_session.id,
    ).delete(synchronize_session=False)
    db.commit()
    return {"success": True}


@router.get("/account/sessions")
def list_sessions(
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    account, active_session = current
    sessions = db.scalars(
        select(AccountSession)
        .where(AccountSession.user_id == account.id)
        .order_by(AccountSession.created_at.desc())
    ).all()
    return {
        "sessions": [
            {
                "id": session.id,
                "user_agent": session.user_agent,
                "created_at": session.created_at.isoformat(),
                "last_seen_at": session.last_seen_at.isoformat(),
                "expires_at": session.expires_at.isoformat(),
                "current": session.id == active_session.id,
            }
            for session in sessions
        ]
    }


@router.delete("/account/sessions/{session_id}")
def revoke_session(
    session_id: str,
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    account, active_session = current
    if session_id == active_session.id:
        raise HTTPException(status_code=400, detail="Use logout to end the current session.")
    session = db.scalar(
        select(AccountSession).where(
            AccountSession.id == session_id,
            AccountSession.user_id == account.id,
        )
    )
    if not session:
        raise HTTPException(status_code=404, detail="Session not found.")
    db.delete(session)
    db.commit()
    return {"success": True}


@router.post("/auth/logout")
def logout(
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    db.delete(current[1])
    db.commit()
    return {"success": True}


@router.delete("/account")
def delete_account(
    data: AccountDeleteRequest,
    current: tuple[Account, AccountSession] = Depends(get_current_session),
    db: Session = Depends(get_db),
):
    account = current[0]
    if data.confirmation != "DELETE":
        raise HTTPException(status_code=400, detail='Type "DELETE" to confirm account deletion.')
    if not _verify_password(data.current_password, account.password_hash):
        raise HTTPException(status_code=400, detail="Current password is incorrect.")
    db.query(AccountSession).filter(AccountSession.user_id == account.id).delete(
        synchronize_session=False
    )
    db.delete(account)
    db.commit()
    return {"success": True}
