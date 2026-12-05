"""Check the actual packaged native binaries, ZIP offsets and client manifest.

Two clients ship from this project: the phone/tablet build and the Android TV
build. They are told apart by their SDK floor, their application id and the TV
only leanback entry, so those are asserted on the packaged APK itself rather than
on a build intermediate.
"""
import argparse
import hashlib
import json
import pathlib
import struct
import sys
import zipfile

from axml import parse as parse_manifest
from bootstrap import ABI_MIN_ALIGNMENT, elf_alignment

LIBRARY_COUNT = {'mobile': 20, 'tv': 20}
LEANBACK = 'android.intent.category.LEANBACK_LAUNCHER'
TOUCHSCREEN = 'android.hardware.touchscreen'

# The phone client ships both 64-bit ABIs; the TV client ships the two ARM ABIs,
# because television boxes are either 32-bit or 64-bit ARM (the X96Max Plus Ultra
# in the field is 32-bit only, while Google TV devices are 64-bit).
CLIENTS = {
    'mobile': {'min_sdk': 35, 'application_id': 'top.tigerest.theater', 'leanback': False, 'banner': False,
               'abis': ['arm64-v8a', 'x86_64']},
    'tv': {'min_sdk': 30, 'application_id': 'top.tigerest.theater.tvnext', 'leanback': True, 'banner': True,
           'abis': ['arm64-v8a', 'armeabi-v7a']},
}


def locked_libraries():
    lock = pathlib.Path(__file__).resolve().parents[1] / 'native-runtime.lock.json'
    return {record['path']: record['sha256'] for record in json.loads(lock.read_text())['libraries']}


def verify_native(path, locked, flavor=None):
    entries = []
    with path.open('rb') as raw, zipfile.ZipFile(path) as archive:
        for item in archive.infolist():
            if not item.filename.startswith('lib/') or not item.filename.endswith('.so'):
                continue
            assert item.compress_type == zipfile.ZIP_STORED, f'{item.filename}: native library compressed'
            raw.seek(item.header_offset)
            header = raw.read(30)
            name, extra = struct.unpack_from('<HH', header, 26)
            offset = item.header_offset + 30 + name + extra
            data = archive.read(item)
            abi = item.filename.split('/')[1]
            # 32-bit ARM only needs the 4 KB page size; 64-bit ABIs must be 16 KB.
            page = ABI_MIN_ALIGNMENT[abi]
            assert offset % page == 0, f'{item.filename}: ZIP offset {offset} not {page}-byte aligned'
            assert hashlib.sha256(data).hexdigest() == locked.get(item.filename), f'{item.filename}: binary differs from pinned upstream runtime'
            entries.append({'path': item.filename, 'offset': offset, 'loadSegmentAlignment': elf_alignment(data, abi),
                            'sha256': hashlib.sha256(data).hexdigest()})
    if flavor:
        expected = LIBRARY_COUNT[flavor]
        assert len(entries) == expected, f'{flavor}: expected {expected} native libraries, found {len(entries)}'
        abis = {item['path'].split('/')[1] for item in entries}
        assert abis == set(CLIENTS[flavor]['abis']), f'{flavor}: expected ABIs {CLIENTS[flavor]["abis"]}, found {sorted(abis)}'
    return entries


def verify_client(path, flavor):
    expectations = CLIENTS[flavor]
    with zipfile.ZipFile(path) as archive:
        manifest = parse_manifest(archive.read('AndroidManifest.xml'))

    package = str(manifest.get('package', ''))
    expected_id = expectations['application_id']
    assert package in (expected_id, expected_id + '.debug'), f'{flavor}: applicationId {package!r} is not {expected_id!r}'

    uses_sdk = manifest.find_all('uses-sdk')
    assert len(uses_sdk) == 1, f'{flavor}: expected exactly one uses-sdk, found {len(uses_sdk)}'
    min_sdk = uses_sdk[0].get('minSdkVersion')
    assert min_sdk == expectations['min_sdk'], f'{flavor}: minSdkVersion is {min_sdk}, expected {expectations["min_sdk"]}'

    categories = {str(node.get('name')) for node in manifest.find_all('category')}
    has_leanback = LEANBACK in categories
    assert has_leanback == expectations['leanback'], f'{flavor}: leanback launcher category present={has_leanback}'
    assert 'android.intent.category.LAUNCHER' in categories, f'{flavor}: missing the phone launcher category'

    features = {str(node.get('name')): node.get('required') for node in manifest.find_all('uses-feature')}
    if flavor == 'tv':
        assert 'android.software.leanback' in features, 'tv: missing the leanback uses-feature'
        assert features.get(TOUCHSCREEN) is False, 'tv: the touchscreen must not be required'
    else:
        assert not features, f'mobile: unexpected uses-feature entries {sorted(features)}'

    applications = manifest.find_all('application')
    assert len(applications) == 1, f'{flavor}: expected exactly one application element'
    banner = applications[0].get('banner')
    assert bool(banner) == expectations['banner'], f'{flavor}: banner attribute present={bool(banner)}'

    return {'applicationId': package, 'minSdkVersion': min_sdk, 'leanback': has_leanback, 'banner': bool(banner)}


def verify(path, flavor=None):
    path = pathlib.Path(path)
    locked = locked_libraries()
    entries = verify_native(path, locked, flavor)
    report = {'apk': path.name, 'sha256': hashlib.sha256(path.read_bytes()).hexdigest(), 'size': path.stat().st_size,
              'libraries': entries, 'native16KBAlignment': True}
    if flavor:
        report['flavor'] = flavor
        report['client'] = verify_client(path, flavor)
        report['abis'] = sorted({item['path'].split('/')[1] for item in entries})
    path.with_suffix('.verification.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps({key: value for key, value in report.items() if key != 'libraries'}, indent=2))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('apk')
    parser.add_argument('--flavor', choices=sorted(CLIENTS), help='also assert the client-specific manifest contract')
    arguments = parser.parse_args()
    verify(arguments.apk, arguments.flavor)
