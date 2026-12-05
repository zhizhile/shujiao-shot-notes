from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
from threading import local

from PIL import Image


def main():
    sys.path.insert(0, str(Path(sys.argv[1]) / 'tools' / 'ocr'))
    import numpy as np
    from rapidocr_onnxruntime import RapidOCR

    workers = int(sys.argv[2]) if len(sys.argv) > 2 else 1
    context = local()

    def recognize(path):
        with Image.open(path) as source:
            frame = np.asarray(source.convert('RGB'))[:, :, ::-1].copy()
        height, width = frame.shape[:2]
        strip = width >= 3 * height
        if not hasattr(context, 'engine') or context.strip != strip:
            # Preserve the native scale of a subtitle strip. The detector's
            # default minimum height would enlarge a 240px strip to 736px.
            options = {'det_limit_side_len': height} if strip else {}
            context.engine = RapidOCR(intra_op_num_threads=1 if workers > 1 else 2,
                                      inter_op_num_threads=1, **options)
            context.strip = strip
        lines, _ = context.engine(frame, use_cls=False)
        return lines or []

    paths = json.load(sys.stdin)
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            output = list(pool.map(recognize, paths))
    else:
        output = [recognize(path) for path in paths]
    sys.stdout.write(json.dumps(output, ensure_ascii=True))


if __name__ == '__main__':
    main()
