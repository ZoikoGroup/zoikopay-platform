from pathlib import Path
import json,re,unicodedata,sys
root=Path(sys.argv[1])
manifest={x['id']:x for x in json.loads((root/'synthetic/manifest.json').read_text())}
rows=json.loads((root/'actual-ocr-results.json').read_text())
def normal(value):return re.sub(r'\s+',' ',unicodedata.normalize('NFKC',value).strip())
def distance(a,b):
 previous=list(range(len(b)+1))
 for i,x in enumerate(a):
  current=[i+1]
  for j,y in enumerate(b):current.append(min(current[-1]+1,previous[j+1]+1,previous[j]+(x!=y)))
  previous=current
 return previous[-1]
chars=edits=0;valid=True;audited=0
for row in rows:
 if row['condition']!='clean':continue
 raw=json.loads((root/'raw-synthetic-ocr'/(row['id']+'.json')).read_text());truth=normal('\n'.join(manifest[row['id']]['lines']));actual=normal('\n'.join(x['text'] for x in raw['lines']));n=distance(truth,actual)
 valid=valid and n==row['characterEdits'] and len(truth)==row['groundTruthCharacters'];chars+=len(truth);edits+=n;audited+=1
metrics=json.loads((root/'ocr-metrics.json').read_text());valid=valid and chars==metrics['groundTruthCharacters'] and edits==metrics['characterEdits']
result={'mode':'INDEPENDENT_PYTHON_RECOMPUTATION_FROM_ACTUAL_SYNTHETIC_OCR_OUTPUT','cleanDocumentsAudited':audited,'characters':chars,'edits':edits,'status':'PASS' if valid else 'FAIL'};(root/'independent-metrics-audit.json').write_text(json.dumps(result,indent=2));print(result)
