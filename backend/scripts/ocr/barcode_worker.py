"""Private, bounded, local PDF417 barcode reader (US/Canada driving licences, AAMVA). No network, no barcode text in logs.
Uses zxing-cpp (Apache-2.0, the ZXing C++ port) from the same local Python environment as the OCR worker."""
import json, os, sys, socket
from pathlib import Path

def denied(*args, **kwargs):
    raise RuntimeError('network_disabled')
socket.socket.connect = denied
socket.socket.connect_ex = denied
socket.create_connection = denied

def main():
    from PIL import Image
    import pypdfium2 as pdfium
    import zxingcpp
    request = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    source = Path(request['input'])
    if source.stat().st_size > 2097152:
        raise ValueError('input_limit')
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
    texts = []
    for image in pages:
        for result in zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.PDF417, text_mode=zxingcpp.TextMode.Plain):
            if result.valid and result.text:
                if len(result.text) > 4096: raise ValueError('output_limit')
                texts.append(result.text)
                if len(texts) > 5: raise ValueError('barcode_limit')
        image.close()
    output = Path(request['output'])
    with output.open('x', encoding='utf8') as f:
        os.chmod(output, 0o600)
        json.dump({'barcodes': texts}, f, ensure_ascii=False)

if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Only a static code is observable; never exception content, file text, names or identifiers.
        sys.exit(2)
