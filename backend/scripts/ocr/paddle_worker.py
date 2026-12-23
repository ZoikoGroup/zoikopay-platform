"""Private, bounded, local OCR worker. No network, no document text in logs."""
import json, os, sys, socket, hashlib
from pathlib import Path

def denied(*args, **kwargs):
    raise RuntimeError('network_disabled')
socket.socket.connect = denied
socket.socket.connect_ex = denied
socket.create_connection = denied
os.environ['PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK'] = 'True'
os.environ['PADDLE_PDX_MODEL_SOURCE'] = 'BOS'

def verified_model(path):
    root = Path(path)
    if not root.is_absolute() or root.is_symlink() or not root.is_dir():
        raise ValueError('invalid_model')
    manifest = root / 'zoiko-sha256.json'
    if manifest.is_symlink() or manifest.stat().st_size > 65536:
        raise ValueError('invalid_manifest')
    entries = json.loads(manifest.read_text())
    if not entries or len(entries) > 100:
        raise ValueError('invalid_manifest')
    actual = {str(p.relative_to(root)) for p in root.rglob('*') if p.is_file() and p.name != 'zoiko-sha256.json'}
    if actual != set(entries):
        raise ValueError('model_manifest_incomplete')
    for name, digest in entries.items():
        p = root / name
        if p.is_symlink() or not p.resolve().is_relative_to(root.resolve()) or not p.is_file() or p.stat().st_size > 300_000_000:
            raise ValueError('invalid_model_file')
        if hashlib.sha256(p.read_bytes()).hexdigest() != digest:
            raise ValueError('model_hash_mismatch')
    return str(root)

def main():
    from PIL import Image
    import numpy as np
    import pypdfium2 as pdfium
    from paddleocr import PaddleOCR
    import yaml
    request = json.loads(Path(sys.argv[1]).read_text())
    source = Path(request['input'])
    if source.stat().st_size > 2097152:
        raise ValueError('input_limit')
    detection = verified_model(request['detection'])
    recognition = verified_model(request['recognition'])
    Image.MAX_IMAGE_PIXELS = 20_000_000
    pages = []
    total_pixels = 0
    if source.suffix == '.pdf':
        pdf = pdfium.PdfDocument(str(source))
        try:
            if not 1 <= len(pdf) <= 5:
                raise ValueError('page_limit')
            for index in range(len(pdf)):
                page = pdf[index]
                try:
                    w, h = page.get_size()
                    total_pixels += w * h * 4
                    if w <= 0 or h <= 0 or total_pixels > 20_000_000:
                        raise ValueError('pixel_limit')
                    bitmap = page.render(scale=2)
                    try: pages.append(bitmap.to_pil().convert('RGB').copy())
                    finally: bitmap.close()
                finally: page.close()
        finally: pdf.close()
    else:
        with Image.open(source) as image:
            if image.width * image.height > 20_000_000 or getattr(image, 'n_frames', 1) != 1:
                raise ValueError('pixel_or_frame_limit')
            pages.append(image.convert('RGB').copy())
    det_name = yaml.safe_load((Path(detection)/'inference.yml').read_text())['Global']['model_name']
    rec_name = yaml.safe_load((Path(recognition)/'inference.yml').read_text())['Global']['model_name']
    engine = PaddleOCR(text_detection_model_name=det_name, text_recognition_model_name=rec_name,
                       text_detection_model_dir=detection, text_recognition_model_dir=recognition,
                       use_doc_orientation_classify=False, use_doc_unwarping=False,
                       use_textline_orientation=False, device='cpu', cpu_threads=1,
                       enable_mkldnn=False)
    lines = []
    for image in pages:
        for result in engine.predict(np.asarray(image)):
            data = result.json
            if isinstance(data, str): data = json.loads(data)
            data = data.get('res', data)
            texts, scores = data.get('rec_texts', []), data.get('rec_scores', [])
            if len(texts) != len(scores): raise ValueError('invalid_output')
            for text, score in zip(texts, scores):
                if len(text) > 512 or not 0 <= float(score) <= 1: raise ValueError('output_limit')
                lines.append({'text': text, 'confidence': float(score)})
                if len(lines) > 4000: raise ValueError('line_limit')
        image.close()
    output = Path(request['output'])
    with output.open('x', encoding='utf8') as f:
        os.chmod(output, 0o600)
        json.dump({'language': request['language'], 'pages': len(pages), 'lines': lines}, f, ensure_ascii=False)

if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Only a static code is observable; never exception content, file text, names or identifiers.
        sys.exit(2)
