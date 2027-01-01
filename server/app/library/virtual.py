"""Virtual tags (PROJECT.md decision 239): a column calculated from a track's other tags,
written as a pattern like the organiser's:

    {genre} · {decade}        {label|album}        [Disc {disc}, ]{track:02}

- `{name}` is one of the query engine's VIRTUAL_TOKENS, or any tag by its own name (`{mood}`).
- `{a|b}` is the first of a and b that has a value; `{name:02}` pads numbers with zeros.
- `[ ... ]` is left out when any tag inside has no value. A missing value is otherwise blank.

The pattern becomes one SQL text expression, so a virtual tag sorts and filters like any other
field and is never stored: it follows the tags by itself. Every piece of text in it is a bound
parameter.
"""

import re
from collections.abc import Callable
from typing import Any

from sqlalchemy import ColumnElement, Text, and_, case, func, literal

PREFIX = "virtual:"
MAX_PATTERN = 250
_NAME = r"[^{}\[\]|:]+"
_TOKEN = re.compile(r"\{(" + _NAME + r"(?:\|" + _NAME + r")*)(?::(\d{1,2}))?\}")
_GROUP = re.compile(r"\[([^\[\]]*)\]")


def expression(pattern: str, value: Callable[[str], ColumnElement[Any]]) -> ColumnElement[str]:
    """The pattern over `value(name)`, each a text expression. ValueError for a bad one."""
    if not _TOKEN.search(pattern) or len(pattern) > MAX_PATTERN:
        raise ValueError(f"Enter up to {MAX_PATTERN} characters with at least one {{tag}}.")

    def token(m: re.Match[str]) -> ColumnElement[Any]:
        names = [n.strip().lower() for n in m.group(1).split("|")]
        v = func.coalesce(*[func.nullif(value(n), "") for n in names], "")
        width = int(m.group(2) or 0)
        if not width:
            return v
        short = and_(v.op("~")(r"^\d+$"), func.length(v) < width)
        return case((short, func.lpad(v, width, "0")), else_=v)

    def pieces(text: str) -> tuple[list[ColumnElement[Any]], list[ColumnElement[Any]]]:
        """Everything in the text, and the tags among it."""
        out: list[ColumnElement[Any]] = []
        tags: list[ColumnElement[Any]] = []
        at = 0
        for m in [*_TOKEN.finditer(text), None]:
            plain = text[at : m.start() if m else None]
            if set(plain) & set("{}[]"):
                raise ValueError("Every { and [ must be closed, and [ ] cannot be nested.")
            if plain:
                out.append(literal(plain, Text))
            if m:
                tags.append(token(m))
                out.append(tags[-1])
                at = m.end()
        return out, tags

    parts: list[ColumnElement[Any]] = []
    for i, text in enumerate(_GROUP.split(pattern)):
        out, tags = pieces(text)
        if i % 2 == 0:
            parts += out
        elif not tags:
            raise ValueError("An optional part [ ] needs a {tag} in it.")
        else:
            parts.append(case((and_(*[t != "" for t in tags]), func.concat(*out)), else_=""))
    return func.concat(*parts)
