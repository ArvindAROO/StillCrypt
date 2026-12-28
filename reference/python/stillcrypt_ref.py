#!/usr/bin/env python3
"""Independent reference implementation of the StillCrypt v1 file format.

Written from docs/FORMAT.md alone, deliberately without reading the TypeScript
plugin source, so the two implementations cross-check each other through
test-vectors/v1.json.

Usage:
    python stillcrypt_ref.py decrypt FILE [--password-stdin]
"""

import argparse
import base64
import binascii
import getpass
import hmac
import hashlib
import re
import sys
import unicodedata
from typing import Dict, Optional, Tuple

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

VERSION = 1
SUITE = 1
MIN_ITERATIONS = 600_000
MAX_ITERATIONS = 10_000_000
SALT_LEN = 16
IV_LEN = 12
TAG_LEN = 16
AAD_LEN = 22
HEADER_LEN = AAD_LEN + IV_LEN
LINE = 76

INFO = {
    "enc": b"stillcrypt/v1/enc",
    "iv": b"stillcrypt/v1/iv",
    "fp": b"stillcrypt/v1/fp",
    "check": b"stillcrypt/v1/check",
}
CHECK_MESSAGE = b"stillcrypt-check"

MD_OPEN = b"```stillcrypt-v1\n"
MD_CLOSE = b"```\n"
FOOTER_MARKER = b"%%stillcrypt-links%%\n"
ATT_MAGIC = b"stillcrypt-v1\n"

# Any container version is recognised as locked, so a newer format is never mistaken for plaintext.
MD_ANY_VERSION = re.compile(rb"\A```stillcrypt-v([0-9]+)\r?\n")
ATT_ANY_VERSION = re.compile(rb"\Astillcrypt-v([0-9]+)\r?\n")


class FormatError(Exception):
    """Raised for any file that does not follow docs/FORMAT.md, or fails to decrypt."""


# --- keys -----------------------------------------------------------------


def _check_kdf(salt: bytes, iterations: int) -> None:
    if len(salt) != SALT_LEN:
        raise FormatError("salt must be 16 bytes")
    if not MIN_ITERATIONS <= iterations <= MAX_ITERATIONS:
        raise FormatError("iterations out of range")


def derive_root(password: str, salt: bytes, iterations: int) -> bytes:
    _check_kdf(salt, iterations)
    pw = unicodedata.normalize("NFC", password).encode("utf-8")
    return hashlib.pbkdf2_hmac("sha256", pw, salt, iterations, dklen=32)


def subkeys(root: bytes) -> Dict[str, bytes]:
    return {
        name: HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info).derive(root)
        for name, info in INFO.items()
    }


def check_value(keys: Dict[str, bytes]) -> bytes:
    return hmac.new(keys["check"], CHECK_MESSAGE, hashlib.sha256).digest()


# --- payload --------------------------------------------------------------


def encode_aad(salt: bytes, iterations: int) -> bytes:
    _check_kdf(salt, iterations)
    return bytes([VERSION, SUITE]) + iterations.to_bytes(4, "big") + salt


def synthetic_iv(keys: Dict[str, bytes], aad: bytes, plaintext: bytes) -> bytes:
    return hmac.new(keys["iv"], aad + plaintext, hashlib.sha256).digest()[:IV_LEN]


def seal(keys: Dict[str, bytes], salt: bytes, iterations: int, plaintext: bytes) -> bytes:
    aad = encode_aad(salt, iterations)
    iv = synthetic_iv(keys, aad, plaintext)
    return aad + iv + AESGCM(keys["enc"]).encrypt(iv, plaintext, aad)


def parse_payload(payload: bytes) -> Tuple[bytes, int, bytes, bytes, bytes]:
    """Returns (aad, iterations, salt, iv, sealed) after header validation."""
    if len(payload) < HEADER_LEN + TAG_LEN:
        raise FormatError("payload too short")
    if payload[0] != VERSION:
        raise FormatError("unsupported version")
    if payload[1] != SUITE:
        raise FormatError("unsupported suite")
    iterations = int.from_bytes(payload[2:6], "big")
    salt = payload[6:AAD_LEN]
    _check_kdf(salt, iterations)
    return payload[:AAD_LEN], iterations, salt, payload[AAD_LEN:HEADER_LEN], payload[HEADER_LEN:]


def open_payload(keys: Dict[str, bytes], payload: bytes) -> bytes:
    aad, _iterations, _salt, iv, sealed = parse_payload(payload)
    try:
        plaintext = AESGCM(keys["enc"]).decrypt(iv, sealed, aad)
    except InvalidTag:
        raise FormatError("wrong password or damaged file") from None
    if not hmac.compare_digest(synthetic_iv(keys, aad, plaintext), iv):
        raise FormatError("synthetic IV mismatch")
    return plaintext


# --- containers -----------------------------------------------------------


def b64decode_strict(text: str) -> bytes:
    try:
        raw = base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError):
        raise FormatError("invalid base64") from None
    if base64.b64encode(raw).decode("ascii") != text:
        raise FormatError("non-canonical base64")
    return raw


def build_markdown(payload: bytes, footer: Optional[str]) -> bytes:
    text = base64.b64encode(payload)
    lines = [text[i : i + LINE] + b"\n" for i in range(0, len(text), LINE)]
    out = MD_OPEN + b"".join(lines) + MD_CLOSE
    if footer is not None:
        if footer == "" or "\n" in footer or "\r" in footer:
            raise FormatError("footer must be one non-empty line")
        out += FOOTER_MARKER + footer.encode("utf-8") + b"\n"
    return out


def parse_markdown(data: bytes) -> Tuple[bytes, Optional[str]]:
    data = data.replace(b"\r\n", b"\n")
    m = MD_ANY_VERSION.match(data)
    if m and m.group(1) != b"1":
        raise FormatError("unsupported container version")
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        raise FormatError("container is not UTF-8") from None
    if not data.startswith(MD_OPEN):
        raise FormatError("missing stillcrypt-v1 fence")
    rest = data[len(MD_OPEN) :]
    end = rest.find(b"\n" + MD_CLOSE)
    if rest.startswith(MD_CLOSE) or end < 0:
        raise FormatError("missing closing fence")
    body = rest[:end].split(b"\n")
    tail = rest[end + 1 + len(MD_CLOSE) :]
    for i, line in enumerate(body):
        last = i == len(body) - 1
        if (not last and len(line) != LINE) or not 1 <= len(line) <= LINE:
            raise FormatError("bad base64 line length")
    try:
        text = b"".join(body).decode("ascii")
    except UnicodeDecodeError:
        raise FormatError("invalid base64") from None
    payload = b64decode_strict(text)
    if tail == b"":
        return payload, None
    if not tail.startswith(FOOTER_MARKER):
        raise FormatError("unexpected text after the encrypted block")
    footer = tail[len(FOOTER_MARKER) :]
    if not footer.endswith(b"\n") or footer.count(b"\n") != 1 or footer == b"\n" or b"\r" in footer:
        raise FormatError("footer must be one non-empty line")
    return payload, footer[:-1].decode("utf-8")


def build_attachment(payload: bytes) -> bytes:
    return ATT_MAGIC + payload


def parse_attachment(data: bytes) -> bytes:
    m = ATT_ANY_VERSION.match(data)
    if not m:
        raise FormatError("missing stillcrypt-v1 magic")
    if m.group(1) != b"1":
        raise FormatError("unsupported container version")
    return data[m.end() :]


def is_markdown(path: str) -> bool:
    return path.lower().endswith(".md")


def is_locked(path: str, data: bytes) -> bool:
    """FORMAT.md sections 9-10: the magic prefix of any container version, LF or CR LF."""
    pattern = MD_ANY_VERSION if is_markdown(path) else ATT_ANY_VERSION
    return pattern.match(data) is not None


def payload_of(path: str, data: bytes) -> bytes:
    return parse_markdown(data)[0] if is_markdown(path) else parse_attachment(data)


def decrypt_file(password: str, path: str, data: bytes) -> bytes:
    payload = payload_of(path, data)
    _aad, iterations, salt, _iv, _sealed = parse_payload(payload)
    return open_payload(subkeys(derive_root(password, salt, iterations)), payload)


# --- CLI ------------------------------------------------------------------


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Decrypt a StillCrypt v1 file to standard output.")
    sub = parser.add_subparsers(dest="cmd", required=True)
    dec = sub.add_parser("decrypt")
    dec.add_argument("file")
    dec.add_argument("--password-stdin", action="store_true")
    args = parser.parse_args(argv)

    if args.password_stdin:
        password = sys.stdin.buffer.read().decode("utf-8")
        for ending in ("\r\n", "\n"):
            if password.endswith(ending):
                password = password[: -len(ending)]
                break
    else:
        password = getpass.getpass("Password: ")
    with open(args.file, "rb") as fh:
        data = fh.read()
    try:
        plaintext = decrypt_file(password, args.file, data)
    except FormatError as err:
        print(f"{args.file}: {err}", file=sys.stderr)
        return 2
    sys.stdout.buffer.write(plaintext)
    return 0


if __name__ == "__main__":
    sys.exit(main())
