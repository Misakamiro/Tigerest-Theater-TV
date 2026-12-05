"""Materialize the pinned TV runtime, without generating or modifying the lock."""
import hashlib
import json
import pathlib
import sys
import zipfile

from bootstrap import ROOT, download

lock = json.loads((ROOT / "native-runtime.lock.json").read_text(encoding="utf-8"))
apk = pathlib.Path(sys.argv[1]) if len(sys.argv) == 2 else download("mpv.apk", lock["artifact"])
assert hashlib.sha256(apk.read_bytes()).hexdigest() == lock["artifact"]["sha256"]
with zipfile.ZipFile(apk) as z:
    for lib in lock["libraries"]:
        path = pathlib.PurePosixPath(lib["path"])
        if path.parts[1] not in {"arm64-v8a", "armeabi-v7a"}:
            continue
        data = z.read(str(path))
        assert hashlib.sha256(data).hexdigest() == lib["sha256"]
        dest = ROOT / "app/src/main/jniLibs" / path.relative_to("lib")
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
    for name in z.namelist():
        if name.startswith("assets/") and ("cacert" in name or name.endswith((".ttf", ".otf"))):
            path = pathlib.PurePosixPath(name)
            assert ".." not in path.parts
            dest = ROOT / "app/src/main" / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(name))
