"""Who may use the demo: one visitor at a time, the others in line. No clock or network of its own, so it can be tested."""

import secrets
from dataclasses import dataclass, field

VISIT = 600  # seconds one visit lasts at most
TURN = 90  # to come in once it's your turn; a page in the background hears of it a minute late
IDLE = 100  # without a sign of life; browsers let a page in the background speak once a minute
AWAY = 8  # after the page said goodbye, which it also does when it is only reloaded
MOST = 40  # in line, and from one address
MOST_EACH = 3


class Full(Exception):
    pass


@dataclass
class Visitor:
    address: str
    seen: float
    left: float | None = None


@dataclass
class Line:
    waiting: dict[str, Visitor] = field(default_factory=dict[str, Visitor])
    ready: bool = False  # Krill runs and is as new
    offered: tuple[str, float] | None = None
    active: str | None = None
    visitor: Visitor | None = None
    started: float = 0

    def join(self, address: str, now: float) -> str:
        everyone = [*self.waiting.values(), *([self.visitor] if self.visitor else [])]
        if len(self.waiting) >= MOST or sum(v.address == address for v in everyone) >= MOST_EACH:
            raise Full
        ticket = secrets.token_urlsafe(24)
        self.waiting[ticket] = Visitor(address, now)
        return ticket

    def seen(self, ticket: str, now: float) -> bool:
        v = self.visitor if ticket == self.active else self.waiting.get(ticket)
        if v:
            v.seen, v.left = now, None
        return v is not None

    def leave(self, ticket: str, now: float) -> None:
        if v := self.visitor if ticket == self.active else self.waiting.get(ticket):
            v.left = now

    def enter(self, ticket: str, now: float) -> bool:
        if ticket == self.active:
            return True
        if not self.ready or not self.offered or self.offered[0] != ticket:
            return False
        self.active, self.visitor, self.started = ticket, self.waiting.pop(ticket), now
        self.offered, self.ready = None, False
        return self.seen(ticket, now)

    def tick(self, now: float) -> bool:
        """Drop who went away. True when a visit just ended, and Krill must be made new."""

        def gone(v: Visitor) -> bool:
            return now - v.seen > IDLE or (v.left is not None and now - v.left > AWAY)

        self.waiting = {t: v for t, v in self.waiting.items() if not gone(v)}
        if self.offered and (self.offered[0] not in self.waiting or now - self.offered[1] > TURN):
            self.waiting.pop(self.offered[0], None)
            self.offered = None
        if self.visitor and (gone(self.visitor) or now - self.started > VISIT):
            self.active = self.visitor = None
            return True
        if self.ready and not self.offered and self.waiting:
            self.offered = (next(iter(self.waiting)), now)
        return False

    def state(self, ticket: str | None, now: float) -> dict[str, object]:
        left = max(0, round(VISIT - (now - self.started))) if self.active else 0
        if ticket and ticket == self.active:
            return {"state": "in", "left": left}
        if ticket in self.waiting:
            place = list(self.waiting).index(ticket)
            if self.offered and self.offered[0] == ticket:
                return {"state": "turn", "left": max(0, round(TURN - (now - self.offered[1])))}
            wait = left + place * VISIT
            return {"state": "waiting", "place": place + 1, "wait": wait}
        return {"state": "out", "busy": bool(self.active or self.waiting), "waiting": len(self.waiting)}
