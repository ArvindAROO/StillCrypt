"""Tests for the independent Python reference implementation of docs/FORMAT.md."""

import base64
import json
import subprocess
import sys
from pathlib import Path

import pytest

import gen_vectors
import stillcrypt_ref as ref

HERE = Path(__file__).resolve().parent
VECTORS = HERE.parent.parent / "test-vectors" / "v1.json"


@pytest.fixture(scope="module")
def keys():
    root = ref.derive_root(gen_vectors.PASSWORD, gen_vectors.SALT, gen_vectors.ITERATIONS)
    return ref.subkeys(root)


def test_roundtrip_all_cases(keys):
    for case in gen_vectors.cases():
        payload = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, case["plaintext"])
        assert ref.open_payload(keys, payload) == case["plaintext"], case["name"]


def test_deterministic(keys):
    a = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"same note")
    b = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"same note")
    assert a == b
    c = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"same note!")
    assert a[22:34] != c[22:34]


def test_nfd_password_same_root():
    nfc = gen_vectors.PASSWORD
    nfd = gen_vectors.PASSWORD_NFD
    assert nfc != nfd
    assert ref.derive_root(nfd, gen_vectors.SALT, gen_vectors.ITERATIONS) == ref.derive_root(
        nfc, gen_vectors.SALT, gen_vectors.ITERATIONS
    )


def test_tamper_rejected(keys):
    payload = bytearray(ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"secret"))
    payload[40] ^= 1
    with pytest.raises(ref.FormatError):
        ref.open_payload(keys, bytes(payload))


def test_iterations_bounds_enforced(keys):
    with pytest.raises(ref.FormatError):
        ref.parse_payload(bytes([1, 1]) + (599_999).to_bytes(4, "big") + bytes(16 + 12 + 16))
    with pytest.raises(ref.FormatError):
        ref.parse_payload(bytes([1, 1]) + (10_000_001).to_bytes(4, "big") + bytes(16 + 12 + 16))
    with pytest.raises(ref.FormatError):
        ref.parse_payload(bytes([2, 1]) + (600_000).to_bytes(4, "big") + bytes(16 + 12 + 16))


def test_crlf_container_parses(keys):
    payload = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"x" * 200)
    file = ref.build_markdown(payload, "[[A]] #b")
    assert ref.parse_markdown(file.replace(b"\n", b"\r\n")) == (payload, "[[A]] #b")


def test_markdown_lines_are_76_wide(keys):
    payload = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"y" * 500)
    lines = ref.build_markdown(payload, None).decode().split("\n")
    body = lines[1:-2]
    assert all(len(line) == 76 for line in body[:-1])
    assert 1 <= len(body[-1]) <= 76
    assert lines[-2] == "```" and lines[-1] == ""


def test_damaged_markdown_rejected(keys):
    payload = ref.seal(keys, gen_vectors.SALT, gen_vectors.ITERATIONS, b"z" * 100)
    good = ref.build_markdown(payload, "[[A]]")
    for bad in [
        good + b"extra\n",
        good.replace(b"```\n%%", b"%%"),
        good[:60],
        good.replace(b"\n", b"\n\n", 1),
        good.replace(b"%%stillcrypt-links%%\n[[A]]\n", b"%%stillcrypt-links%%\n"),
    ]:
        with pytest.raises(ref.FormatError):
            ref.parse_markdown(bad)


def test_noncanonical_base64_rejected():
    with pytest.raises(ref.FormatError):
        ref.b64decode_strict("YR==")
    with pytest.raises(ref.FormatError):
        ref.b64decode_strict("YQ")
    assert ref.b64decode_strict("YQ==") == b"a"


def test_decrypt_file_with_password_for_every_vector_case():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    for case in vectors["cases"]:
        data = base64.b64decode(case["file_b64"])
        assert ref.decrypt_file(vectors["password"], case["path"], data) == base64.b64decode(case["plaintext_b64"])


def test_vectors_reproducible():
    assert gen_vectors.render() == VECTORS.read_text(encoding="utf-8")


def test_cli_decrypts_a_file(tmp_path):
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    case = next(c for c in vectors["cases"] if c["name"] == "md-with-footer")
    note = tmp_path / "note.md"
    note.write_bytes(base64.b64decode(case["file_b64"]))
    out = subprocess.run(
        [sys.executable, str(HERE / "stillcrypt_ref.py"), "decrypt", str(note), "--password-stdin"],
        input=(vectors["password"] + "\n").encode(),
        capture_output=True,
        check=True,
    )
    assert out.stdout == base64.b64decode(case["plaintext_b64"])


def test_future_container_versions_are_locked_but_unsupported():
    assert ref.is_locked("a.md", b"```stillcrypt-v2\nAAAA\n```\n")
    assert ref.is_locked("a.md", b"```stillcrypt-v10\r\nAAAA\r\n```\r\n")
    assert ref.is_locked("a.png", b"stillcrypt-v3\n\x00\x01")
    assert not ref.is_locked("a.md", b"```stillcrypt-vx\n")
    assert not ref.is_locked("a.md", b"\xef\xbb\xbf```stillcrypt-v1\n")
    with pytest.raises(ref.FormatError, match="unsupported"):
        ref.parse_markdown(b"```stillcrypt-v2\nAAAA\n```\n")
    with pytest.raises(ref.FormatError, match="unsupported"):
        ref.parse_attachment(b"stillcrypt-v3\n\x00")


def test_every_reject_vector_fails_cleanly():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    assert len(vectors["reject"]) >= 15
    for r in vectors["reject"]:
        data = base64.b64decode(r["file_b64"])
        assert ref.is_locked(r["path"], data) == r["locked"], r["name"]
        with pytest.raises(ref.FormatError):
            ref.decrypt_file(vectors["password"], r["path"], data)


def test_case_kdf_overrides_are_honoured():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    case = next(c for c in vectors["cases"] if c["name"] == "md-kdf-override")
    assert case["kdf"]["iterations"] == 600_001
    assert case["kdf"]["salt_b64"] != vectors["kdf"]["salt_b64"]


def test_six_byte_note_fills_exactly_one_76_char_line():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    case = next(c for c in vectors["cases"] if c["name"] == "md-six-bytes")
    lines = base64.b64decode(case["file_b64"]).decode().split("\n")
    assert len(lines[1]) == 76 and lines[2] == "```"


def test_cli_strips_one_crlf_from_stdin(tmp_path):
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))
    case = next(c for c in vectors["cases"] if c["name"] == "md-ascii-lf")
    note = tmp_path / "note.md"
    note.write_bytes(base64.b64decode(case["file_b64"]))
    out = subprocess.run(
        [sys.executable, str(HERE / "stillcrypt_ref.py"), "decrypt", str(note), "--password-stdin"],
        input=(vectors["password"] + "\r\n").encode(),
        capture_output=True,
    )
    assert out.returncode == 0, out.stderr
    assert out.stdout == base64.b64decode(case["plaintext_b64"])
