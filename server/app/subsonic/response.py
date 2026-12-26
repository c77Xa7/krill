"""Subsonic responses in XML or JSON (T8.2).

Payloads are plain dicts: scalar values become XML attributes (JSON fields), dicts become child
elements, lists of dicts become repeated child elements, and the key "value" is an element's
text. None values are left out of both formats.
"""

import json
from typing import Any
from xml.etree import ElementTree as ET

from fastapi import Response

API_VERSION = "1.16.1"
SERVER_TYPE = "krill"
SERVER_VERSION = "0.1.0"
XMLNS = "http://subsonic.org/restapi"

# Subsonic error codes.
GENERIC = 0
MISSING_PARAM = 10
CLIENT_TOO_OLD = 20
WRONG_CREDENTIALS = 40
TOKEN_NOT_SUPPORTED = 41
AUTH_NOT_SUPPORTED = 42
CONFLICTING_AUTH = 43
INVALID_API_KEY = 44
NOT_AUTHORIZED = 50
NOT_FOUND = 70


class SubsonicError(Exception):
    def __init__(self, code: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def _xml_value(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    return str(v)


def _to_xml(parent: ET.Element, name: str, content: Any) -> None:
    if isinstance(content, list):
        for item in content:
            _to_xml(parent, name, item)
        return
    el = ET.SubElement(parent, name)
    if not isinstance(content, dict):
        el.text = _xml_value(content)
        return
    for k, v in content.items():
        if v is None:
            continue
        if k == "value":
            el.text = _xml_value(v)
        elif isinstance(v, (dict, list)):
            _to_xml(el, k, v)
        else:
            el.set(k, _xml_value(v))


def _clean(v: Any) -> Any:
    if isinstance(v, dict):
        return {k: _clean(x) for k, x in v.items() if x is not None}
    if isinstance(v, list):
        return [_clean(x) for x in v]
    return v


def _base(status: str) -> dict[str, Any]:
    return {
        "status": status,
        "version": API_VERSION,
        "type": SERVER_TYPE,
        "serverVersion": SERVER_VERSION,
        "openSubsonic": True,
    }


def render(fmt: str, status: str, payload: dict[str, Any], callback: str | None = None) -> Response:
    body = {**_base(status), **payload}
    if fmt in ("json", "jsonp"):
        text = json.dumps({"subsonic-response": _clean(body)}, ensure_ascii=False)
        if fmt == "jsonp" and callback and callback.replace("_", "").replace(".", "").isalnum():
            return Response(f"{callback}({text});", media_type="application/javascript")
        return Response(text, media_type="application/json")
    root = ET.Element("subsonic-response", {"xmlns": XMLNS})
    for k, v in body.items():
        if v is None:
            continue
        if isinstance(v, (dict, list)):
            _to_xml(root, k, v)
        else:
            root.set(k, _xml_value(v))
    xml = b'<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="utf-8")
    return Response(xml, media_type="text/xml; charset=utf-8")


def ok(fmt: str, payload: dict[str, Any] | None = None, callback: str | None = None) -> Response:
    return render(fmt, "ok", payload or {}, callback)


def error(fmt: str, code: int, message: str, callback: str | None = None) -> Response:
    return render(fmt, "failed", {"error": {"code": code, "message": message}}, callback)
