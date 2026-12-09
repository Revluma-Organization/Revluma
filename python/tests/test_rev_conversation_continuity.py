"""Rev must hold a real two-way conversation.

Production regression (Dec 2026): ``:name::uuid`` is not a bind parameter in
SQLAlchemy 2.x ``text()`` (its bind regex refuses a name followed by ``:``),
so the literal ``:conversation_id::uuid`` reached Postgres and every
statement written that way failed. ``safe_query`` and the persistence
helpers swallow errors by design, so nothing surfaced: Rev never loaded the
earlier turns of a conversation, never saved conversation state or the
context window (0 of 81 recent conversations had either), and answered every
message as if it were the first. "What's good" after "Hello chat" was then
refused as an off-topic general-knowledge question.
"""
from __future__ import annotations

import json
import pathlib
import re

from sqlalchemy.dialects import postgresql

from src.agents.investigation import (
    INTENT_SOCIAL,
    _social_kind,
    load_conversation_context,
    route_message,
)
from src.intelligence.investigation_outcomes import capability_decision

SRC = pathlib.Path(__file__).resolve().parents[1] / "src"
# ":name::type" (a bind followed by a Postgres cast) - never valid in text().
_BROKEN_BIND_CAST = re.compile(r"(?<![:\w]):[A-Za-z_]\w*::")


def test_no_sql_uses_the_bind_then_double_colon_cast_form():
    offenders = []
    for path in SRC.rglob("*.py"):
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if _BROKEN_BIND_CAST.search(line):
                offenders.append(f"{path.relative_to(SRC)}:{number}: {line.strip()}")
    assert not offenders, (
        "Use CAST(:name AS type) instead of :name::type; SQLAlchemy text() does not "
        "bind the latter:\n" + "\n".join(offenders))


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def mappings(self):
        return self

    def all(self):
        return list(self._rows)


class _PostgresLikeSession:
    """Rejects any statement whose parameters SQLAlchemy did not bind, the way
    Postgres rejects the unbound literal ``:conversation_id::uuid``."""

    bind = None

    def __init__(self, history):
        self.history = history
        self.statements = []

    def execute(self, statement, params=None):
        compiled = statement.compile(dialect=postgresql.psycopg2.dialect())
        unbound = set(params or {}) - set(compiled.params)
        if unbound:
            raise RuntimeError(f"syntax error: unbound parameters {sorted(unbound)}")
        sql = str(compiled)
        self.statements.append(sql)
        if "FROM conversation_messages" in sql:
            return _Result(list(reversed(self.history)))
        if "FROM conversations" in sql:
            return _Result([{"summary": None, "context_window": None}])
        return _Result([])

    def rollback(self):
        pass

    def commit(self):
        pass


def test_conversation_history_is_loaded_so_rev_remembers_earlier_turns():
    session = _PostgresLikeSession([
        {"role": "user", "content": json.dumps({"text": "Hello chat"})},
        {"role": "rev", "content": {"text": "Hey, good to see you. How's your day going?"}},
    ])
    context = load_conversation_context(
        "1dc6aa19-9737-4770-a340-ff812a8b139a", "user-1",
        "682f747b-a51d-594f-abde-54b86ecd0613", session)

    assert [turn["text"] for turn in context["recent_turns"]] == [
        "Hello chat", "Hey, good to see you. How's your day going?"]
    assert len(session.statements) == 2


def test_casual_openers_are_small_talk_not_questions():
    for message in ("What's good", "What’s good?", "whats up", "yo what's happening",
                    "sup", "wassup chat", "How’s it going", "What's new"):
        assert _social_kind(message) == "wellbeing", message
    for message in ("what's good for conversion?", "what's happening with my orders",
                    "what is the capital of France", "What should I fix first?"):
        assert _social_kind(message) is None, message


def test_whats_good_routes_to_conversation_on_the_fast_path():
    routing = route_message("What's good", {}, {})
    assert routing["classification"]["intent"] == INTENT_SOCIAL
    assert routing["source"] == "fast_path"


def test_scope_heuristic_never_refuses_small_talk_the_router_settled():
    for intent in ("social", "greeting", "identity", "general", "clarify"):
        assert capability_decision("What's good", intent=intent) is None, intent
    # Unclassified callers keep the conservative behaviour.
    assert capability_decision("What's good")["code"] == "out_of_domain"
    # Trivia routed to the knowledge path still meets the scope guard.
    assert capability_decision("Who won the 1998 football World Cup?",
                               intent="knowledge")["code"] == "out_of_domain"
    # Explicit off-domain requests are refused whatever the routing said.
    assert capability_decision("What is the capital of France?",
                               intent="general")["code"] == "out_of_domain"
