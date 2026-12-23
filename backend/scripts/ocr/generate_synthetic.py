"""Generate visibly fictional OCR smoke documents. Never reads merchant/customer data."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import sys
root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True, mode=0o700)
font = ImageFont.load_default(size=48)
image = Image.new('RGB',(1800,1000),'white')
draw = ImageDraw.Draw(image)
for index,text in enumerate(['SYNTHETIC TEST ONLY - NOT VALID EVIDENCE','Business name: Fictional Shoes','Registration number: 12345678']):
    draw.text((70,65+index*160),text,font=font,fill='black')
for extension in ['png','jpg','pdf']:
    image.save(root/('business.'+extension),resolution=144)
