"""Refresh the client part of a verified native source companion for an unchanged runtime."""
import argparse
import hashlib
import json
import pathlib
import subprocess
import tempfile
import zipfile


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify_tv_runtime(previous_lock, lock, runtime, apk):
    from bootstrap import elf_alignment
    def metadata(info):
        return {k: v for k, v in info.items() if k != "libraries"}
    if metadata(previous_lock) != metadata(lock) or digest(runtime.read_bytes()) != lock["artifact"]["sha256"]:
        raise ValueError("Runtime artifact does not match the source companion")
    libraries = {entry["path"]: entry for entry in lock["libraries"]}
    previous = {entry["path"]: entry for entry in previous_lock["libraries"]}
    if len(libraries) != len(lock["libraries"]) or any(libraries.get(k) != v for k, v in previous.items()):
        raise ValueError("Original runtime records changed")
    with zipfile.ZipFile(runtime) as upstream, zipfile.ZipFile(apk) as client:
        arm = ("lib/arm64-v8a/", "lib/armeabi-v7a/")
        expected = {n for n in upstream.namelist() if n.startswith(arm) and n.endswith(".so")}
        shipped = {n for n in client.namelist() if n.startswith("lib/") and n.endswith(".so")}
        added = libraries.keys() - previous.keys()
        if (expected != shipped or not expected <= libraries.keys() or
            added != {n for n in expected if n.startswith("lib/armeabi-v7a/")}):
            raise ValueError("TV library inventory differs from pinned runtime")
        for path in expected:
            data = upstream.read(path)
            entry = libraries[path]
            if (entry["sha256"] != digest(data) or client.read(path) != data or
                entry["loadSegmentAlignment"] != elf_alignment(data, path.split("/")[1])):
                raise ValueError("TV native library mismatch: " + path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous", type=pathlib.Path, required=True)
    parser.add_argument("--apk", type=pathlib.Path, required=True)
    parser.add_argument("--output", type=pathlib.Path, required=True)
    parser.add_argument("--tv-runtime", type=pathlib.Path, help="Pinned universal mpv APK for the TV companion")
    args = parser.parse_args()
    if args.tv_runtime and digest(args.previous.read_bytes()) != "61a3416869db4a4e9294e571099d18234c3e8be36b61d56ed1e94428a2de8619":
        raise SystemExit("Expected verified upstream v3.2.0 Android source companion")
    repo = pathlib.Path(__file__).resolve().parents[2]
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], cwd=repo):
        raise SystemExit("Commit tracked source changes before packaging their exact revision")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(args.previous) as previous, tempfile.TemporaryDirectory() as temporary:
        if previous.testzip():
            raise SystemExit("Previous companion failed CRC verification")
        manifest = json.loads(previous.read("SOURCE-MANIFEST.json"))
        locked = json.loads((repo / "android/native-runtime.lock.json").read_text(encoding="utf-8"))
        previous_lock = json.loads(previous.read("native-runtime.lock.json"))
        if args.tv_runtime:
            verify_tv_runtime(previous_lock, locked, args.tv_runtime, args.apk)
        elif locked != previous_lock:
            raise SystemExit("Native runtime changed: resolve its corresponding sources before publishing")
        for source in manifest["sources"]:
            data = previous.read("archives/" + source["archive"])
            if len(data) != source["bytes"] or digest(data) != source["sha256"]:
                raise SystemExit("Source archive verification failed: " + source["name"])
        client = next(item for item in manifest["sources"] if item["name"] == "TigerestTheater-client")
        archive = pathlib.Path(temporary) / client["archive"]
        subprocess.run(["git", "archive", "--format=tar", "--output", str(archive), revision], cwd=repo, check=True)
        client_data = archive.read_bytes()
        readme = previous.read("README.md").decode("utf-8")
        old_version = manifest["apk"].removeprefix("TigerestTheater-").removesuffix(".apk")
        new_version = args.apk.name.removeprefix("TigerestTheater-").removesuffix(".apk")
        apk_hash = digest(args.apk.read_bytes())
        readme = readme.replace(old_version, new_version).replace(manifest["apkSha256"], apk_hash).replace(client["version"], revision)
        source_repo = "Misakamiro/Tigerest-Theater-TV" if args.tv_runtime else "Tigerest/Tigerest-Theater"
        client.update(version=revision, source=f"https://github.com/{source_repo}/tree/{revision}",
                      bytes=len(client_data), sha256=digest(client_data))
        manifest.update(apk=args.apk.name, apkSha256=apk_hash)
        encoded = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        replacements = {"archives/" + client["archive"]: client_data, "SOURCE-MANIFEST.json": encoded,
                        "README.md": readme.encode("utf-8"), "native-runtime.lock.json": (repo / "android/native-runtime.lock.json").read_bytes()}
        with zipfile.ZipFile(args.output, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as result:
            for name in previous.namelist():
                result.writestr(name, replacements[name] if name in replacements else previous.read(name))
        with zipfile.ZipFile(args.output) as result:
            if result.testzip():
                raise SystemExit("New companion failed CRC verification")
        manifest_path = args.output.with_name(args.output.name.removesuffix("-Sources.zip") + "-SOURCE-MANIFEST.json")
        manifest_path.write_bytes(encoded)
        print(json.dumps({"revision": revision, "sources": len(manifest["sources"]), "output": str(args.output),
                          "sha256": digest(args.output.read_bytes())}))


if __name__ == "__main__":
    main()
