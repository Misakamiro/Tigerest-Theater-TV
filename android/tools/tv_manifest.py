"""Sign an already verified release APK's metadata using the separate local feed key."""
import argparse
import base64
import hashlib
import json
import pathlib
import re

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.serialization import pkcs12

parser = argparse.ArgumentParser(description=__doc__)
for name in ("apk", "notes", "key", "password_file", "output"):
    parser.add_argument("--" + name.replace("_", "-"), type=pathlib.Path, required=True)
a = parser.parse_args()
match = re.fullmatch(r"TigerestTheater-(\d+\.\d+\.\d+(?:\.[1-9]\d?)?)-android-tv\.apk", a.apk.name)
if not match:
    parser.error("unexpected TV APK filename")
base = "https://github.com/Misakamiro/Tigerest-Theater-TV"
tag = "v" + match[1]
asset = dict(name=a.apk.name, size=a.apk.stat().st_size, state="uploaded",
             digest="sha256:" + hashlib.sha256(a.apk.read_bytes()).hexdigest(),
             browser_download_url=f"{base}/releases/download/{tag}/{a.apk.name}")
release = dict(tag_name=tag, html_url=f"{base}/releases/tag/{tag}", draft=False, prerelease=False,
               body=a.notes.read_text(encoding="utf-8").strip(), assets=[asset])
payload = json.dumps(dict(schema=1, repository=base, release=release), ensure_ascii=False).encode()
key, cert, _ = pkcs12.load_key_and_certificates(a.key.read_bytes(), a.password_file.read_bytes().strip())
public = cert.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
if public != (pathlib.Path(__file__).resolve().parents[1] / "app/src/tv/assets/tv-feed-public.der").read_bytes():
    parser.error("key does not match the TV client's public key")
envelope = dict(payload=base64.b64encode(payload).decode(),
                signature=base64.b64encode(key.sign(payload, padding.PKCS1v15(), hashes.SHA256())).decode())
encoded = json.dumps(envelope).encode()
if len(encoded) > 131072:
    parser.error("release notes exceed TV feed limit")
a.output.write_bytes(encoded)
