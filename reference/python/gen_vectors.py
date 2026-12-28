#!/usr/bin/env python3
"""Generate test-vectors/v1.json deterministically from the Python reference.

Run:  python gen_vectors.py > ../../test-vectors/v1.json
"""

import base64
import json
import random
import unicodedata

import stillcrypt_ref as ref

PASSWORD = unicodedata.normalize("NFC", "correct horse battery staple \u2713 \u00e9")
PASSWORD_NFD = unicodedata.normalize("NFD", PASSWORD)
SALT = bytes(range(16))
ITERATIONS = 600_000


def _seeded_text(n: int) -> bytes:
    rng = random.Random(1)
    alphabet = "abcdefghijklmnopqrstuvwxyz      .,\n#[]"
    return "".join(rng.choice(alphabet) for _ in range(n)).encode("utf-8")


def _seeded_bytes(n: int) -> bytes:
    rng = random.Random(2)
    return bytes(rng.randrange(256) for _ in range(n))


def cases():
    md = lambda name: f"Notes/{name}.md"  # noqa: E731
    return [
        {"name": "md-empty", "path": md("md-empty"), "plaintext": b"", "footer": None},
        {"name": "md-ascii-lf", "path": md("md-ascii-lf"), "plaintext": b"# Title\n\nHello world.\n", "footer": None},
        {
            "name": "md-crlf-bom",
            "path": md("md-crlf-bom"),
            "plaintext": b"\xef\xbb\xbf---\r\ntags: [a]\r\n---\r\nBody line\r\n",
            "footer": None,
        },
        {"name": "md-invalid-utf8", "path": md("md-invalid-utf8"), "plaintext": b"bad \xff\xfe bytes\n", "footer": None},
        {
            "name": "md-unicode",
            "path": md("md-unicode"),
            "plaintext": "Caf\u00e9 \u2615 \U0001f510 \u65e5\u672c\u8a9e\n".encode("utf-8"),
            "footer": None,
        },
        {
            "name": "md-with-footer",
            "path": md("md-with-footer"),
            "plaintext": b"See [[Project X]] and [[Alice#Meeting|notes]].\n![[diagram.png]] #finance\n",
            "footer": "[[Project X]] [[Alice#Meeting]] [[diagram.png]] #finance",
        },
        {
            "name": "md-footer-unicode",
            "path": md("md-footer-unicode"),
            "plaintext": "[[Caf\u00e9 \u2615]] #\u65e5\u672c\n".encode("utf-8"),
            "footer": "[[Caf\u00e9 \u2615]] #\u65e5\u672c",
        },
        {
            # RTL (Arabic, Hebrew), combining marks (Devanagari), Hangul, a ZWJ emoji sequence, and an
            # NFD-decomposed "e\u0301" that must survive byte-exact: only the password is normalized.
            "name": "md-mixed-scripts",
            "path": md("md-mixed-scripts"),
            "plaintext": (
                "\u0645\u0631\u062d\u0628\u0627 \u05e9\u05dc\u05d5\u05dd \u0928\u092e\u0938\u094d\u0924\u0947 "
                "\ud55c\uad6d\uc5b4 \U0001f468\u200d\U0001f469\u200d\U0001f467 Cafe\u0301\n"
                "[[\u0645\u0644\u0627\u062d\u0638\u0627\u062a]] #\u0928\u094b\u091f\n"
            ).encode("utf-8"),
            "footer": "[[\u0645\u0644\u0627\u062d\u0638\u0627\u062a]] #\u0928\u094b\u091f",
        },
        {"name": "md-long", "path": md("md-long"), "plaintext": _seeded_text(10_000), "footer": None},
        # 6 bytes -> a 56-byte payload -> exactly one full 76-character base64 line.
        {"name": "md-six-bytes", "path": md("md-six-bytes"), "plaintext": b"abcdef", "footer": None},
        # Its own salt and iteration count: catches readers that hardcode either.
        {
            "name": "md-kdf-override",
            "path": md("md-kdf-override"),
            "plaintext": b"A note from a different vault.\n",
            "footer": None,
            "kdf": {"salt": bytes(range(16, 32)), "iterations": 600_001},
        },
        {"name": "att-png", "path": "img/a.png", "plaintext": _seeded_bytes(300), "footer": None},
        {"name": "att-empty", "path": "a.bin", "plaintext": b"", "footer": None},
    ]


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def _rejects(files: dict) -> list:
    """Malformed files every reader must refuse. `locked` is what is_locked must say."""
    with_footer = files["md-with-footer"].decode()
    empty = files["md-empty"].decode()
    long_ = files["md-long"].decode()
    att = files["att-png"]
    lines = long_.split("\n")

    def payload_edit(text: str, offset: int, value: int) -> str:
        body = text.split("\n")
        payload = bytearray(base64.b64decode("".join(body[1:-3 if "%%" in text else -2])))
        payload[offset] = value
        return ref.build_markdown(bytes(payload), None).decode()

    md = lambda name, text, locked, reason: {"name": name, "path": f"Notes/{name}.md", "file": text.encode(), "locked": locked, "reason": reason}  # noqa: E731
    sealed_flip = bytearray(base64.b64decode("".join(empty.split("\n")[1:-2])))
    sealed_flip[-1] ^= 1
    return [
        md("missing-close-fence", with_footer.replace("```\n%%", "%%"), True, "no closing fence"),
        md("truncated", with_footer[:60], True, "cut mid-base64"),
        md("blank-line", with_footer.replace("\n", "\n\n", 1), True, "blank line inside the block"),
        md("text-after-footer", with_footer + "extra\n", True, "trailing text"),
        md("footer-marker-only", with_footer.rsplit("\n", 2)[0] + "\n", True, "marker with no footer line"),
        md("short-middle-line", "\n".join(lines[:2] + ["AAAA"] + lines[2:]), True, "a short line before the last"),
        md("trailing-space", long_.replace(lines[1] + "\n", lines[1] + " \n", 1), True, "space after a base64 line"),
        md("non-canonical-base64", empty.replace("d9M=\n", "d9N=\n"), True, "unused bits set"),
        md("non-ascii-in-base64", with_footer.replace("AQ", "\u00c9", 1), True, "non-ASCII inside the block"),
        md("future-container", with_footer.replace("stillcrypt-v1", "stillcrypt-v2", 1), True, "unknown container version"),
        md("payload-version-2", payload_edit(empty, 0, 2), True, "unknown payload version"),
        md("iterations-too-low", payload_edit(empty, 5, 0xBF), True, "599999 iterations"),
        md("tampered-ciphertext", ref.build_markdown(bytes(sealed_flip), None).decode(), True, "GCM tag fails"),
        md("bom-prefix", "\ufeff" + with_footer, False, "byte-order mark before the fence"),
        {"name": "att-missing-magic", "path": "img/missing.png", "file": att[len(ref.ATT_MAGIC):], "locked": False, "reason": "no magic line"},
        {"name": "att-future-magic", "path": "img/future.png", "file": b"stillcrypt-v3\n" + att[len(ref.ATT_MAGIC):], "locked": True, "reason": "unknown container version"},
    ]


def render() -> str:
    keys = ref.subkeys(ref.derive_root(PASSWORD, SALT, ITERATIONS))
    b64 = _b64
    out_cases = []
    files = {}
    for c in cases():
        kdf = c.get("kdf")
        salt, iterations = (kdf["salt"], kdf["iterations"]) if kdf else (SALT, ITERATIONS)
        case_keys = ref.subkeys(ref.derive_root(PASSWORD, salt, iterations)) if kdf else keys
        payload = ref.seal(case_keys, salt, iterations, c["plaintext"])
        if ref.is_markdown(c["path"]):
            file = ref.build_markdown(payload, c["footer"])
        else:
            file = ref.build_attachment(payload)
        files[c["name"]] = file
        entry = {"kdf": {"salt_b64": b64(salt), "iterations": iterations}} if kdf else {}
        out_cases.append(
            {
                **entry,
                "name": c["name"],
                "path": c["path"],
                "plaintext_b64": b64(c["plaintext"]),
                "footer": c["footer"],
                "iv_hex": payload[22:34].hex(),
                "payload_b64": b64(payload),
                "file_b64": b64(file),
            }
        )
    doc = {
        "format": 1,
        "password": PASSWORD,
        "password_nfd": PASSWORD_NFD,
        "kdf": {"salt_b64": b64(SALT), "iterations": ITERATIONS},
        "root_hex": ref.derive_root(PASSWORD, SALT, ITERATIONS).hex(),
        "check_b64": b64(ref.check_value(keys)),
        "cases": out_cases,
        "reject": [
            {"name": r["name"], "path": r["path"], "file_b64": b64(r["file"]), "locked": r["locked"], "reason": r["reason"]}
            for r in _rejects(files)
        ],
    }
    return json.dumps(doc, indent=2, sort_keys=True, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    import sys

    # Bytes, so the output is UTF-8 with LF line endings on every platform (Windows' text stdout is neither).
    sys.stdout.buffer.write(render().encode("utf-8"))
