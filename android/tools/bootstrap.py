"""Prepare portable Android dependencies and verify the bundled mpv runtime."""
import concurrent.futures, hashlib, json, os, pathlib, shutil, struct, subprocess, sys, urllib.request, zipfile

from axml import parse as parse_manifest

ROOT = pathlib.Path(__file__).resolve().parents[1]
CACHE = pathlib.Path(os.environ.get('TIGEREST_ANDROID_DEPS', 'D:/CodexDeps/TigerestTheater/android'))
TAG = '2026-09-17'
# The TV client targets Android 11 boxes; its bundled runtime must run on API 30.
MIN_SUPPORTED_API = 30
# Both 64-bit ABIs must be 16 KB aligned (Android 15+ devices use 16 KB pages).
# The 32-bit ARM runtime is shipped for older TV boxes whose userspace is 32-bit
# only; those run 4 KB pages, and two of the upstream 32-bit libraries are 4 KB
# aligned, so the requirement is per ABI rather than global.
ABI_MIN_ALIGNMENT = {'arm64-v8a': 16384, 'armeabi-v7a': 4096, 'x86_64': 16384}
ABI_PREFIXES = tuple('lib/' + abi + '/' for abi in ABI_MIN_ALIGNMENT)
RUNTIME = {
    'url': f'https://github.com/mpv-android/mpv-android/releases/download/{TAG}/app-default-universal-release.apk',
    'sha256': 'c3b505e45b919b767b9867e7f0d16fd823d77bc7c9a6e6b181b80ea60c018a70',
}

def read(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent':'Tigerest-Android-Build'}), timeout=120) as response:
        return response.read()

def download(name, info):
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / name
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == info['sha256']:
        return path
    temporary = path.with_suffix(path.suffix + '.partial')
    print('Downloading', name, flush=True)
    with urllib.request.urlopen(urllib.request.Request(info['url'], headers={'User-Agent':'Tigerest-Android-Build'}), timeout=120) as response, temporary.open('wb') as output:
        shutil.copyfileobj(response, output)
    digest = hashlib.sha256(temporary.read_bytes()).hexdigest()
    if digest != info['sha256']:
        raise RuntimeError(f'Checksum mismatch for {name}: {digest}')
    temporary.replace(path)
    print('Verified', name, flush=True)
    return path

def extract(path, destination):
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path) as archive:
        for entry in archive.infolist():
            resolved = (destination / entry.filename).resolve()
            if not resolved.is_relative_to(destination.resolve()):
                raise RuntimeError('Unsafe archive entry')
        archive.extractall(destination)

def elf_alignment(data, abi):
    """PT_LOAD alignments, requiring the page size that ABI actually needs."""
    ident = (data[4], data[5])
    if ident == (2, 1):
        offset = struct.unpack_from('<Q', data, 32)[0]
        entry_size, count = struct.unpack_from('<HH', data, 54)
        align_offset, word = 48, '<Q'
    elif ident == (1, 1):
        offset = struct.unpack_from('<I', data, 28)[0]
        entry_size, count = struct.unpack_from('<HH', data, 42)
        align_offset, word = 28, '<I'
    else:
        raise RuntimeError(f'Unexpected ELF header for {abi}: {ident}')
    alignments = [struct.unpack_from(word, data, offset + i * entry_size + align_offset)[0]
                  for i in range(count) if struct.unpack_from('<I', data, offset + i * entry_size)[0] == 1]
    minimum = ABI_MIN_ALIGNMENT[abi]
    if not alignments or min(alignments) < minimum:
        raise RuntimeError(f'{abi} native runtime is not {minimum}-byte aligned: {alignments}')
    return alignments

def apk_min_sdk(apk):
    with zipfile.ZipFile(apk) as archive:
        manifest = parse_manifest(archive.read('AndroidManifest.xml'))
    uses_sdk = manifest.find_all('uses-sdk')
    if not uses_sdk:
        raise RuntimeError('Pinned mpv runtime declares no uses-sdk')
    return uses_sdk[0].get('minSdkVersion')

def native_runtime(apk):
    minimum = apk_min_sdk(apk)
    if minimum is None or minimum > MIN_SUPPORTED_API:
        raise RuntimeError(f'Pinned mpv runtime requires API {minimum}; the TV client supports API {MIN_SUPPORTED_API}')
    print('Native runtime minSdk:', minimum, flush=True)
    records = []
    with zipfile.ZipFile(apk) as archive:
        for name in archive.namelist():
            if name.startswith(ABI_PREFIXES) and name.endswith('.so'):
                abi = name.split('/')[1]
                data = archive.read(name)
                alignments = elf_alignment(data, abi)
                target = ROOT / 'app/src/main/jniLibs' / pathlib.PurePosixPath(name).relative_to('lib')
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                records.append({'path':name, 'sha256':hashlib.sha256(data).hexdigest(), 'loadSegmentAlignment':alignments})
            elif name.startswith('assets/') and any(word in name for word in ('cacert', '.ttf', '.otf')):
                target = ROOT / 'app/src/main' / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(archive.read(name))
    sources = ['app/src/main/java/is/xyz/mpv/MPVLib.kt', 'LICENSE']
    for source in sources:
        data = read(f'https://raw.githubusercontent.com/mpv-android/mpv-android/{TAG}/{source}')
        if source.endswith('.kt') and hashlib.sha256(data).hexdigest() != 'bcc2e35e50e15597e0106b4851357907328e3bf331b41c1fd58bb75906bfaa97':
            raise RuntimeError('JNI binding checksum mismatch')
        target = (ROOT / 'app/src/main/java/is/xyz/mpv/MPVLib.kt' if source.endswith('.kt')
                  else ROOT / 'app/src/main/assets/licenses/mpv-android-MIT.txt')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (ROOT / 'native-runtime.lock.json').write_text(json.dumps({'upstream':'https://github.com/mpv-android/mpv-android', 'tag':TAG, 'artifact':RUNTIME, 'libraries':records}, indent=2), encoding='utf-8')
    print('Native runtime verified:', len(records), 'ELF64 libraries', flush=True)

def main():
    dependencies = json.loads((ROOT / 'toolchain.lock.json').read_text(encoding='utf-8-sig'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        paths = dict(zip(dependencies, pool.map(lambda item: download(*item), dependencies.items())))
    for filename, dirname in [('jdk.zip','java'),('gradle.zip','gradle')]:
        destination = CACHE / dirname
        if not destination.exists(): extract(paths[filename], destination)
    sdk = CACHE / 'sdk'
    sdkmanager = sdk / 'cmdline-tools/latest/bin/sdkmanager.bat'
    if not sdkmanager.exists(): extract(paths['command-tools.zip'], sdk / 'cmdline-tools/latest-parent')
    if not sdkmanager.exists(): shutil.move(str(sdk / 'cmdline-tools/latest-parent/cmdline-tools'), str(sdk / 'cmdline-tools/latest'))
    java = next((CACHE / 'java').glob('*/bin/java.exe')).parent.parent
    env = dict(os.environ, JAVA_HOME=str(java), ANDROID_HOME=str(sdk))
    subprocess.run([str(sdkmanager),f'--sdk_root={sdk}','--licenses'], input=('y\n'*80).encode(), env=env, check=True, stdout=subprocess.DEVNULL)
    subprocess.run([str(sdkmanager),f'--sdk_root={sdk}','platform-tools','platforms;android-36','build-tools;36.0.0'], env=env, check=True)
    native_runtime(paths['mpv.apk'])
    (ROOT / 'local.properties').write_text('sdk.dir=' + str(sdk).replace('\\','/').replace(':','\\:') + '\n', encoding='utf-8')
    (CACHE / 'dependencies.lock.json').write_text(json.dumps(dependencies, indent=2), encoding='utf-8')
    print('JAVA_HOME='+str(java), flush=True)
    print('GRADLE='+str(CACHE / 'gradle/gradle-8.13/bin/gradle.bat'), flush=True)

if __name__ == '__main__': main()
