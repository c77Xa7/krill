"""Hard stop for writes while the assistant's loop runs (CLAUDE.md rule 11).

The loop sets `ASSISTANT_RUNNING` for its whole task. The tag writer, plan approval, undo and
personal-metadata writes call `refuse_if_assistant()` and raise if it is set, so no tool, now or
later, can reach a write path from inside the loop, whatever the model asks for.
"""

from contextvars import ContextVar

ASSISTANT_RUNNING: ContextVar[bool] = ContextVar("assistant_running", default=False)


class AssistantWriteRefused(RuntimeError):
    """A write was attempted from inside the assistant's loop."""


def refuse_if_assistant() -> None:
    if ASSISTANT_RUNNING.get():
        raise AssistantWriteRefused("The assistant can only propose changes; it cannot apply them.")
