"""Fixed synthetic-only corpus. No merchant data or credentials are read."""
import json, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter
root=Path(sys.argv[1]);root.mkdir(parents=True,exist_ok=True,mode=0o700)
font=ImageFont.load_default(size=48)
rows=[]
def add(key,country,kind,lines,extension='png',condition='clean',expiry=None):
    image=Image.new('RGB',(1800,1200),'white');draw=ImageDraw.Draw(image)
    printed=['SYNTHETIC TEST ONLY - NOT VALID EVIDENCE']+lines
    for index,text in enumerate(printed): draw.text((60,55+index*155),text,font=font,fill='black')
    if condition=='blurred': image=image.resize((120,80)).resize((1800,1200)).filter(ImageFilter.GaussianBlur(8))
    path=root/(key+'.'+extension);image.save(path,resolution=144)
    rows.append({'id':key,'file':str(path),'country':country,'kind':kind,'condition':condition,'extension':extension,'lines':printed,'expiry':expiry})
labels={
 'GB':('Business name: Fictional Shoes','Registration number: 12345678'),
 'US':('Business name: Fictional Shoes','Registration number: 12345678'),
 'FR':('Raison sociale: Entreprise Fictive',"Numéro d'immatriculation: 12345678"),
 'DE':('Firmenname: Fiktive Firma','Registernummer: 12345678'),
 'ES':('Nombre: Empresa Ficticia','Número de registro: 12345678')}
for country,lines in labels.items():
    for ext in ['png','jpg','pdf']: add(country+'-business-'+ext,country,'business',list(lines),ext)
for kind,lines in {
 'pan':['Name: Fictional Person','PAN: ABCPV1234D'],
 'bank':['Account holder: Fictional Person','Account number: 0000000000','IFSC: ABCD0123456'],
 'identity':['Name: Fictional Person','Passport number: A1234567','Date of birth: 1990-01-01','Expiry date: 2099-01-01'],
 'gst':['Business name: Fictional Shoes','GSTIN: 27ABCCV1234D1Z5']}.items():
    for ext in ['png','jpg','pdf']:add('IN-'+kind+'-'+ext,'IN',kind,lines,ext,expiry='2099-01-01' if kind=='identity' else None)
add('IN-gst-business-proof','IN','gst_proof',['Business name: Fictional Shoes','GSTIN: 27ABCCV1234D1Z5'])
add('IN-address','IN','address',['Name: Fictional Person','Address: 1 Fictional Road, Test City, TS, 500001'])
add('blank','GB','business',[],condition='blank')
# A blank page contains no watermark either, so this checks truly unreadable/empty extraction.
Image.new('RGB',(1800,1200),'white').save(root/'blank.png');rows[-1]['lines']=[]
add('incomplete','GB','business',['Business name: Fictional Shoes'],condition='incomplete')
add('blurred','GB','business',list(labels['GB']),condition='blurred')
add('expired','IN','identity',['Name: Fictional Person','Passport number: A1234567','Date of birth: 1990-01-01','Expiry date: 2010-01-01'],condition='expired',expiry='2099-01-01')
add('unsupported-language','AQ','business',list(labels['GB']),condition='unsupported')
(root/'malformed.png').write_bytes(b'\x89PNG\r\n\x1a\nINVALID SYNTHETIC IMAGE')
rows.append({'id':'malformed','file':str(root/'malformed.png'),'country':'GB','kind':'business','condition':'malformed','extension':'png','lines':[]})
image=Image.new('RGB',(100,100),'white');image.save(root/'six-pages.pdf',save_all=True,append_images=[image.copy() for _ in range(5)])
rows.append({'id':'six-pages','file':str(root/'six-pages.pdf'),'country':'GB','kind':'business','condition':'page_limit','extension':'pdf','lines':[]})
(root/'manifest.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2))
print(len(rows))
