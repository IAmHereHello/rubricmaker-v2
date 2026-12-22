"""Personal settings of the app itself: own shortcuts and which updates were read.

Stored in the existing app_settings table, so they follow the installation, not the browser.
"""
import json
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as DBSession

from ..database import get_db
from ..sharing import get_setting, set_setting

router = APIRouter(prefix="/ui-settings", tags=["ui-settings"])

DEFAULTS = {"shortcuts": {}, "updates_read": [], "updates_muted": False}


class UiSettings(BaseModel):
    """Only the fields that are sent are changed."""
    shortcuts: Optional[Dict[str, str]] = Field(default=None, max_length=50)
    updates_read: Optional[List[str]] = Field(default=None, max_length=2000)
    updates_muted: Optional[bool] = None


def _read(db, name):
    raw = get_setting(db, f"ui_{name}")
    if raw is None:
        return DEFAULTS[name]
    try:
        value = json.loads(raw)
    except ValueError:
        return DEFAULTS[name]
    return value if isinstance(value, type(DEFAULTS[name])) else DEFAULTS[name]


@router.get("")
def get_ui_settings(db: DBSession = Depends(get_db)):
    return {name: _read(db, name) for name in DEFAULTS}


@router.put("")
def put_ui_settings(body: UiSettings, db: DBSession = Depends(get_db)):
    for name, value in body.model_dump(exclude_none=True).items():
        set_setting(db, f"ui_{name}", json.dumps(value))
    return get_ui_settings(db)
