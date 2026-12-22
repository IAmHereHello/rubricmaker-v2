from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.database import Base
from backend.routers.ui_settings import UiSettings, get_ui_settings, put_ui_settings
from backend.sharing import get_setting, set_setting


def make_db():
    db = sessionmaker(bind=create_engine("sqlite://"))()
    Base.metadata.create_all(db.get_bind())
    return db


def test_defaults_when_nothing_saved():
    assert get_ui_settings(make_db()) == {"shortcuts": {}, "updates_read": [], "updates_muted": False}


def test_only_sent_fields_change():
    db = make_db()
    set_setting(db, "teacher_name", "Jan")
    put_ui_settings(UiSettings(shortcuts={"max": "x"}), db)
    put_ui_settings(UiSettings(updates_read=["a"], updates_muted=True), db)
    assert get_ui_settings(db) == {"shortcuts": {"max": "x"}, "updates_read": ["a"], "updates_muted": True}
    put_ui_settings(UiSettings(shortcuts={}, updates_muted=False), db)
    assert get_ui_settings(db) == {"shortcuts": {}, "updates_read": ["a"], "updates_muted": False}
    assert get_setting(db, "teacher_name") == "Jan"


def test_broken_value_falls_back_to_default():
    db = make_db()
    set_setting(db, "ui_shortcuts", "{oeps")
    set_setting(db, "ui_updates_read", '"tekst"')
    assert get_ui_settings(db)["shortcuts"] == {}
    assert get_ui_settings(db)["updates_read"] == []
