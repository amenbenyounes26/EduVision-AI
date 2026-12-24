import argparse, requests
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('--image',required=True); p.add_argument('--server',default='http://127.0.0.1:5000'); p.add_argument('--session-id')
a=p.parse_args(); f=Path(a.image)
if not f.is_file(): raise SystemExit('Image introuvable')
data={'session_id':a.session_id} if a.session_id else {}
with f.open('rb') as stream:
    r=requests.post(a.server+'/api/capture/image',files={'file':(f.name,stream)},data=data,timeout=60)
print(r.status_code,r.text); r.raise_for_status()
