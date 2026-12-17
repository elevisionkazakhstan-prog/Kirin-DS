import os, json, time, urllib.request

KEY = os.environ['RENDER_API_KEY']
SID = 'srv-dci053ivcj2c73dedji0'
BASE = 'https://api.render.com/v1'

def rd(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method,
        headers={'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json', 'Accept': 'application/json'},
        data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req) as r:
            t = r.read().decode()
            return json.loads(t) if t else None
    except urllib.error.HTTPError as e:
        raise Exception(f'{method} {path} -> {e.code} {e.read().decode()[:300]}')

svc = rd('GET', f'/services/{SID}')
sd = svc['serviceDetails']
url = sd.get('url')
print('service', SID, url)

disks = rd('GET', f'/disks?serviceId={SID}')
arr = disks if isinstance(disks, list) else []
if not any((d.get('disk', d)).get('serviceId') == SID for d in arr):
    d = rd('POST', '/disks', {'name': 'data', 'sizeGB': 1, 'mountPath': '/data', 'serviceId': SID})
    print('disk created', d.get('id') if isinstance(d, dict) else d)
else:
    print('disk exists')

env = [
    {'key': 'NODE_VERSION', 'value': '20.11.1'},
    {'key': 'DATA_DIR', 'value': '/data'},
    {'key': 'BOT_TOKEN', 'value': os.environ['TG_BOT_TOKEN']},
    {'key': 'BOT_USERNAME', 'value': os.environ.get('TG_BOT_USERNAME', '')},
    {'key': 'OWNER_TG_ID', 'value': '399824123'},
    {'key': 'WEBAPP_URL', 'value': url},
]
if os.environ.get('GEMINI_API_KEY'):
    env.append({'key': 'GEMINI_API_KEY', 'value': os.environ['GEMINI_API_KEY']})
rd('PUT', f'/services/{SID}/env-vars', env)
print('env set:', [e['key'] for e in env])

dep = rd('POST', f'/services/{SID}/deploys', {'clearCache': False})
did = dep['id'] if isinstance(dep, dict) else dep
print('deploy', did)
for i in range(80):
    time.sleep(8)
    st = rd('GET', f'/services/{SID}/deploys/{did}')
    s = st.get('status')
    print(' ', s, flush=True)
    if s == 'live':
        break
    if s in ('build_failed', 'deactivated', 'canceled', 'pre_deploy_failed'):
        raise SystemExit('fail ' + s)
json.dump({'serviceId': SID, 'url': url, 'deploy': did, 'status': s}, open(os.path.expanduser('~/el/elevision-sales-system/deploy-result.json'), 'w'), indent=2)
print('DONE', url)
