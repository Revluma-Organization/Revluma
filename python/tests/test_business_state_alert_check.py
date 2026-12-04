"""The alert-queue check and per-stage build timings.

Production, 4 Dec 2026: every Casa Carlini build ran ~40 s and ended "partial"
with the single warning "Alert queue availability could not be checked.",
although all source reads succeeded and each query ran in under a millisecond.
The check was the last statement of the long read scope; the persistence
statements, each on its own connection, succeeded on the same builds.

These tests pin the fix: the check runs on the persistence path after the read
scope is released, a positive answer is cached, an unneeded check never
downgrades complete metrics, and stage timings reach the lease row so the next
slow build is attributable from SQL alone.
"""

from __future__ import annotations

import json

import pytest

from src.intelligence import business_state


class _Result:
    def __init__(self, rows=None, scalar=None):
        self._rows = rows or []
        self._scalar = scalar
        self.rowcount = 1

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        # Aggregate reads always return one row; zeros model an idle store.
        return self._rows[0] if self._rows else (0, 0, 0, 0, 0)

    def scalar(self):
        return self._scalar

    def mappings(self):
        return self

    def all(self):
        return list(self._rows)


class _Scope:
    def __init__(self, db):
        self._db = db

    def rollback(self):
        self._db.open = False


class FakeBuildDB:
    """A session double that answers each build statement by its SQL text."""

    def __init__(self, *, alert_check_raises=False, churn_risk=0):
        self.alert_check_raises = alert_check_raises
        self.churn_risk = churn_risk
        self.open = False
        self.statements: list[str] = []
        self.alert_check_while_scope_open: list[bool] = []

    def in_transaction(self):
        return self.open

    def begin(self):
        self.open = True
        return _Scope(self)

    def begin_nested(self):  # pragma: no cover - not reached by the build
        raise NotImplementedError

    def rollback(self):
        self.open = False

    def commit(self):
        self.open = False

    def execute(self, statement, params=None):
        sql = str(statement)
        self.statements.append(sql)
        if "FROM stores" in sql:
            return _Result(rows=[("store-1", None)])
        if "rfm_segment IN ('at_risk', 'hibernating')" in sql:
            return _Result(rows=[(self.churn_risk, 0, 0.5)])
        if "to_regclass('public.alert_queue')" in sql:
            self.alert_check_while_scope_open.append(self.open)
            if self.alert_check_raises:
                raise TimeoutError("QueuePool limit reached")
            return _Result(scalar=True)
        if "to_regclass" in sql:
            return _Result(scalar=False)
        if "SELECT is_current FROM business_states" in sql:
            return _Result(scalar=True)
        return _Result()


@pytest.fixture(autouse=True)
def _session_persistence(monkeypatch):
    # No persistence URL: _persist_execute falls back to the caller's session,
    # which keeps the build hermetic and lets the double observe every write.
    monkeypatch.setattr(business_state, "_PERSIST_ENGINE", None)
    monkeypatch.setattr(business_state, "_PERSIST_ENGINE_READY", True)
    monkeypatch.setattr(business_state, "_ALERT_QUEUE_CONFIRMED", False)


def test_the_alert_check_runs_after_the_read_scope_is_released():
    db = FakeBuildDB()
    state = business_state._build_business_state_unlocked("org-1", db)

    assert db.alert_check_while_scope_open == [False], (
        "the check must not be the last statement of the long read transaction"
    )
    assert "Alert queue availability could not be checked." not in state.warnings
    assert state.computation_status == "complete", state.warnings


def test_a_failed_check_with_no_alerts_owed_does_not_downgrade_the_snapshot():
    db = FakeBuildDB(alert_check_raises=True)
    diagnostics: dict = {}
    state = business_state._build_business_state_unlocked("org-1", db, diagnostics)

    assert state.anomalies == []
    assert "Alert queue availability could not be checked." not in state.warnings
    assert state.computation_status == "complete", state.warnings
    assert diagnostics["alert_check_error"] == "TimeoutError"


def test_a_failed_check_when_alerts_are_owed_still_marks_partial():
    # Twelve churn-risk customers produce an anomaly, so an alert is owed and
    # failing to verify the queue really does degrade the snapshot.
    db = FakeBuildDB(alert_check_raises=True, churn_risk=12)
    state = business_state._build_business_state_unlocked("org-1", db)

    assert [a["metric"] for a in state.anomalies] == ["churn_risk"]
    assert state.computation_status == "partial"
    assert "Alert queue availability could not be checked." in state.warnings


def test_a_build_with_owed_alerts_queues_them_when_the_check_succeeds():
    db = FakeBuildDB(churn_risk=12)
    state = business_state._build_business_state_unlocked("org-1", db)

    assert state.computation_status == "complete"
    assert any("INSERT INTO alert_queue" in sql for sql in db.statements)


def test_a_positive_answer_is_cached_and_a_negative_one_is_rechecked(monkeypatch):
    calls: list[str] = []
    answers = iter([False, True])

    def fake_persist(_db, sql, params=None, *, scalar=False):
        calls.append(sql)
        return next(answers)

    monkeypatch.setattr(business_state, "_persist_execute", fake_persist)

    assert business_state._alert_queue_available(object()) is False
    assert business_state._alert_queue_available(object()) is True
    assert business_state._alert_queue_available(object()) is True
    assert len(calls) == 2, "a confirmed table must not be re-queried on every build"
    assert all("to_regclass('public.alert_queue')" in sql for sql in calls)


def test_every_build_stage_is_timed():
    diagnostics: dict = {}
    business_state._build_business_state_unlocked("org-1", FakeBuildDB(), diagnostics)

    stages = diagnostics["stages_ms"]
    assert list(stages) == [
        "stores", "baseline", "events", "revenue", "carts", "customers",
        "customer_context", "opportunities", "read_release", "alert_check",
        "persistence",
    ]
    assert all(isinstance(value, int) and value >= 0 for value in stages.values())


def test_the_wrapper_hands_its_diagnostics_to_the_lease_release(monkeypatch):
    released: list[dict] = []

    monkeypatch.setattr(
        business_state, "_acquire_business_state_lock", lambda _o, _db: ("job", "tok")
    )
    monkeypatch.setattr(
        business_state,
        "_release_business_state_lock",
        lambda handle, _db, **kwargs: released.append(kwargs),
    )

    class Built:
        id = "state-1"
        computation_status = "complete"

    def fake_build(_org, _db, diagnostics):
        diagnostics["stages_ms"] = {"stores": 3}
        return Built()

    monkeypatch.setattr(business_state, "_build_business_state_unlocked", fake_build)
    business_state.build_business_state_with_status("org-1", db=None)

    assert released[0]["diagnostics"] == {"stages_ms": {"stores": 3}}


def test_the_release_stores_bounded_stage_timings():
    from tests.test_business_state_refresh import FakeLockDB

    db = FakeLockDB()
    business_state._release_business_state_lock(
        ("business-state-build:org-1", "tok"),
        db,
        outcome="rebuilt",
        diagnostics={
            "stages_ms": {"stores": 12, "revenue": 7.9, "bogus": "x", "flag": True},
            "alert_check_error": "TimeoutError" * 20,
        },
    )

    sql, params = db.statements[0]
    assert "'stages_ms', CAST(:stages_ms AS JSONB)" in sql
    assert json.loads(params["stages_ms"]) == {"stores": 12, "revenue": 7}
    assert len(params["alert_check_error"]) == 80


def test_the_release_without_diagnostics_stores_nothing_extra():
    from tests.test_business_state_refresh import FakeLockDB

    db = FakeLockDB()
    business_state._release_business_state_lock(("business-state-build:org-1", "tok"), db)

    _sql, params = db.statements[0]
    assert params["stages_ms"] is None
    assert params["alert_check_error"] is None
