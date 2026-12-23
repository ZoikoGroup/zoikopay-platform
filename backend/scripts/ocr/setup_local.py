"""Explicit local TEST model setup. Downloads public software/models only; never accepts documents or credentials.
Run with an isolated Python environment containing requirements.txt. The emitted config is private and gitignored.
"""
from pathlib import Path
import argparse, hashlib, json, os, sys, urllib.request
MODELS = ['PP-OCRv5_mobile_det', 'en_PP-OCRv5_mobile_rec', 'latin_PP-OCRv5_mobile_rec']

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--directory', required=True)
    args = parser.parse_args()
    root = Path(args.directory).resolve()
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    provenance = []
    for model in MODELS:
        folder = root / model
        if folder.exists(): raise ValueError('Refusing to overwrite existing model files')
        folder.mkdir(mode=0o700)
        # Public upstream publisher only; pin the returned revision for every artifact in this setup run.
        with urllib.request.urlopen('https://huggingface.co/api/models/PaddlePaddle/' + model, timeout=30) as response:
            revision = json.load(response)['sha']
        if len(revision) != 40 or any(c not in '0123456789abcdef' for c in revision): raise ValueError('Invalid upstream revision')
        entries = {}
        for name in ['inference.json','inference.pdiparams','inference.yml']:
            url = 'https://huggingface.co/PaddlePaddle/' + model + '/resolve/' + revision + '/' + name
            with urllib.request.urlopen(url,timeout=60) as response, (folder/name).open('xb') as output:
                total = 0
                while chunk := response.read(65536):
                    total += len(chunk)
                    if total > 300_000_000: raise ValueError('Model size limit')
                    output.write(chunk)
            entries[name] = hashlib.sha256((folder/name).read_bytes()).hexdigest()
        (folder/'zoiko-sha256.json').write_text(json.dumps(entries,indent=2))
        provenance.append({'publisher':'PaddlePaddle','model':model,'revision':revision,'sha256':entries})
    languages = {language: {'detection':str(root/MODELS[0]),'recognition':str(root/model)} for language,model in [('en',MODELS[1]),('fr',MODELS[2]),('de',MODELS[2]),('es',MODELS[2])]}
    config = {'engine':'PADDLE_LOCAL','python':sys.executable,'languages':languages,'countries':{'IN':'en','GB':'en','US':'en','FR':'fr','DE':'de','ES':'es'}}
    for name,data in [('config.json',config),('model-provenance.json',provenance)]:
        with (root/name).open('x') as f:
            os.chmod(root/name,0o600)
            json.dump(data,f,indent=2)
    print('Local OCR models and private configuration prepared. See the runbook before enabling TEST extraction.')

if __name__ == '__main__': main()
