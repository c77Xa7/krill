"""Pictures a user puts in a chat message: checked, made smaller and stored without their metadata
(a phone photo says where it was taken), then sent to the model as data URLs."""

import base64
import binascii
import io

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_IMAGES = 4
MAX_BYTES = 10 * 1024 * 1024
MAX_SIDE = 1568  # models scale larger ones down themselves
FORMATS = ("JPEG", "PNG", "WEBP", "GIF")


class BadImage(ValueError):
    pass


def prepare(data: str) -> bytes:
    """A base64 upload as a small JPEG; BadImage when it is no readable picture."""
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as e:
        raise BadImage("That picture did not arrive whole.") from e
    if len(raw) > MAX_BYTES:
        raise BadImage("Pictures can be at most 10 MB.")
    try:
        with Image.open(io.BytesIO(raw), formats=FORMATS) as im:
            im.draft("RGB", (MAX_SIDE, MAX_SIDE))
            im = ImageOps.exif_transpose(im)
            im.thumbnail((MAX_SIDE, MAX_SIDE))
            if im.mode != "RGB":  # what is see-through becomes white, not black
                clear = im.convert("RGBA")
                im = Image.new("RGB", clear.size, "white")
                im.paste(clear, mask=clear)
            out = io.BytesIO()
            im.save(out, "JPEG", quality=85)
    except (
        UnidentifiedImageError,
        OSError,
        SyntaxError,
        ValueError,
        Image.DecompressionBombError,
    ) as e:
        raise BadImage("Use a JPEG, PNG, WebP or GIF picture.") from e
    return out.getvalue()


def data_url(data: bytes) -> str:
    return "data:image/jpeg;base64," + base64.b64encode(data).decode()
