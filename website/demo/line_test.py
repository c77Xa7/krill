# python -m unittest website/demo/line_test.py
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from line import AWAY, IDLE, MOST_EACH, TURN, VISIT, Full, Line


class LineTest(unittest.TestCase):
    def setUp(self):
        self.line = Line(ready=True)
        self.a, self.b = self.line.join("a", 0), self.line.join("b", 0)
        self.line.tick(0)

    def test_one_at_a_time_and_new_in_between(self):
        self.assertFalse(self.line.enter(self.b, 1))  # not their turn
        self.assertTrue(self.line.enter(self.a, 1))
        self.line.tick(2)
        self.assertEqual(self.line.state(self.b, 2)["place"], 1)
        self.assertFalse(self.line.enter(self.b, 2))
        self.line.leave(self.a, 10)
        self.assertFalse(self.line.tick(10 + AWAY))
        self.assertTrue(self.line.tick(11 + AWAY))
        self.line.tick(20)
        self.assertFalse(self.line.enter(self.b, 20))  # Krill is not new yet
        self.line.ready = True
        self.line.tick(21)
        self.assertEqual(self.line.state(self.b, 21)["state"], "turn")
        self.assertTrue(self.line.enter(self.b, 22))
        self.assertFalse(self.line.enter(self.a, 23))  # the first one is out

    def test_a_reload_is_not_goodbye(self):
        self.line.enter(self.a, 1)
        self.line.leave(self.a, 5)
        self.line.seen(self.a, 6)
        self.assertFalse(self.line.tick(6 + AWAY * 2))
        self.assertTrue(self.line.enter(self.a, 7))

    def test_a_visit_ends_by_itself(self):
        self.line.enter(self.a, 0)
        for t in range(0, VISIT + 1, 10):
            self.line.seen(self.a, t)
            self.assertFalse(self.line.tick(t))
        self.assertTrue(self.line.tick(VISIT + 1))

    def test_who_goes_quiet_loses_the_place(self):
        self.line.seen(self.b, TURN)
        self.line.tick(TURN + 1)  # a did not come in
        self.assertEqual(self.line.state(self.a, TURN + 1)["state"], "out")
        self.line.tick(TURN + 2)
        self.assertEqual(self.line.state(self.b, TURN + 2)["state"], "turn")
        self.line.enter(self.b, TURN + 3)
        self.assertTrue(self.line.tick(TURN + 4 + IDLE))

    def test_one_address_cannot_fill_the_line(self):
        for _ in range(MOST_EACH - 1):
            self.line.join("a", 0)
        self.assertRaises(Full, self.line.join, "a", 0)


if __name__ == "__main__":
    unittest.main()
