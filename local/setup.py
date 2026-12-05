from concurrent.futures import ThreadPoolExecutor
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen


ROOT = Path('D:/ShotNotesData/tools')
SPEECH = ROOT / 'speech'
SENSE_VOICE = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/'
ASSETS = {
    'model.int8.onnx': SENSE_VOICE + 'model.int8.onnx',
    'tokens.txt': SENSE_VOICE + 'tokens.txt',
    'silero_vad.onnx': 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
}
AUDIO_TAGGER = 'sherpa-onnx-zipformer-small-audio-tagging-2024-04-15'
AUDIO_TAGGER_URL = f'https://github.com/k2-fsa/sherpa-onnx/releases/download/audio-tagging-models/{AUDIO_TAGGER}.tar.bz2'


def download(name):
    target = SPEECH / name
    if target.is_file():
        return
    temporary = target.with_suffix(target.suffix + '.part')
    print(f'正在下载 {name}', flush=True)
    try:
        with urlopen(ASSETS[name], timeout=90) as source, temporary.open('wb') as dest:
            shutil.copyfileobj(source, dest)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def download_audio_tagger():
    target = ROOT / 'audio-tags'
    files = ('model.int8.onnx', 'class_labels_indices.csv')
    if all((target / name).is_file() for name in files):
        return
    target.mkdir(exist_ok=True)
    print('正在下载本地音频分类模型', flush=True)
    with TemporaryDirectory(dir=target) as temporary:
        work = Path(temporary)
        archive = work / 'audio.tar.bz2'
        with urlopen(AUDIO_TAGGER_URL, timeout=90) as source, archive.open('wb') as dest:
            shutil.copyfileobj(source, dest)
        with tarfile.open(archive) as data:
            for name in files:
                with data.extractfile(f'{AUDIO_TAGGER}/{name}') as source, (work / name).open('wb') as dest:
                    shutil.copyfileobj(source, dest)
                (work / name).replace(target / name)


def main():
    SPEECH.mkdir(parents=True, exist_ok=True)
    missing = [package for module, package in [('PIL', 'Pillow'), ('numpy', 'numpy'), ('imageio_ffmpeg', 'imageio-ffmpeg')]
               if importlib.util.find_spec(module) is None]
    if missing:
        subprocess.run([sys.executable, '-m', 'pip', 'install', *missing], check=True)
    subprocess.run([sys.executable, '-m', 'pip', 'install', '--upgrade', '--target', str(ROOT / 'python'),
                    'sherpa-onnx==1.13.8'], check=True)
    subprocess.run([sys.executable, '-m', 'pip', 'install', '--upgrade', '--target', str(ROOT / 'ocr'),
                    'rapidocr-onnxruntime==1.4.4'], check=True)
    if not os.environ.get('SHOT_NOTES_API_BASE', '').strip():
        node = shutil.which('node')
        npm = shutil.which('npm.cmd') or shutil.which('npm')
        if not node or not npm:
            raise SystemExit('需要 Node.js 与 npm 来安装 Codex CLI。')
        subprocess.run([npm, 'install', '--prefix', str(ROOT / 'codex'), '--no-audit', '--no-fund', '@openai/codex@0.167.1'], check=True)
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(download, ASSETS))
    download_audio_tagger()
    print('本地依赖已就绪。')


if __name__ == '__main__':
    main()
