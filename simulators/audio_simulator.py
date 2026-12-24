import argparse, requests
from pathlib import Path
p=argparse.ArgumentParser()
p.add_argument('--audio',required=True); p.add_argument('--server',default='http://127.0.0.1:5000'); p.add_argument('--session-id')
a=p.parse_args(); f=Path(a.audio)
if not f.is_file(): raise SystemExit('Audio introuvable')
data={'session_id':a.session_id} if a.session_id else {}
with f.open('rb') as stream:
    r=requests.post(a.server+'/api/capture/audio',files={'file':(f.name,stream)},data=data,timeout=180)
print(r.status_code,r.text); r.raise_for_status()
