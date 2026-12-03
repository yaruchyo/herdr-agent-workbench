"""Recoverable transfer of general-checkout edits using Git's merge machinery.

Prepare records both workspaces and computes staged/working tree merges using
temporary indexes and synthetic commits. Real refs and working files stay put
until apply. Records live outside project files and support idempotent resume.
"""
import base64
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import uuid

def git(root,*args,data=None,env=None,ok=(0,)):
    p=subprocess.run(['git','--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false',*args],cwd=root,input=data,
      capture_output=True,timeout=60,env={**os.environ,**(env or {})})
    if p.returncode not in ok:raise ValueError(p.stderr.decode('utf-8','replace').strip() or 'Git operation failed')
    return p.stdout

def digest(data):return hashlib.sha256(data).hexdigest()
def image(path):
    if path.is_symlink():return {'kind':'link','data':base64.b64encode(os.fsencode(os.readlink(path))).decode(),'mode':0o777}
    if not path.exists():return None
    if not path.is_file():raise ValueError('Directory/submodule collision: '+str(path))
    data=path.read_bytes()
    return {'kind':'file','data':base64.b64encode(data).decode(),'mode':stat.S_IMODE(path.stat().st_mode)}
def path_at(root,name):
    path=Path(name)
    if path.is_absolute() or '..' in path.parts or '.git' in path.parts:raise ValueError('Invalid relative path')
    target=Path(root)
    for part in path.parts[:-1]:
        target/=part
        if target.is_symlink():raise ValueError('Symlink parent: '+name)
    return Path(root)/path
def write_image(path,value):
    if value is None:
        if path.is_file() or path.is_symlink():path.unlink()
        return
    path.parent.mkdir(parents=True,exist_ok=True)
    if value['kind']=='link':
        temp=path.parent/('.herdr-transfer-'+uuid.uuid4().hex);os.symlink(os.fsdecode(base64.b64decode(value['data'])),temp)
    else:
        fd,name=tempfile.mkstemp(prefix='.herdr-transfer-',dir=path.parent);temp=Path(name)
        with os.fdopen(fd,'wb') as stream:stream.write(base64.b64decode(value['data']));stream.flush();os.fsync(stream.fileno())
        os.chmod(temp,value['mode'])
    os.replace(temp,path)

def paths(root):
    fields=git(root,'status','--porcelain=v1','-z','--no-renames','--untracked-files=all').split(b'\0')
    out=[]
    for entry in fields:
        if not entry:continue
        if b'U' in entry[:2] or entry[:2] in (b'AA',b'DD'):raise ValueError('Resolve existing Git conflicts before transferring changes')
        name=os.fsdecode(entry[3:])
        target=Path(root)/name
        if target.is_dir() and entry[:2]==b'??':
            # Git collapses untracked nested repositories into a directory row.
            # Never move directory trees as portable untracked file data.
            continue
        if target.is_dir():raise ValueError('Commit or separately resolve submodule/directory changes before transfer: '+name)
        out.append(name)
    return out

def snapshot(root):
    root=str(Path(root).resolve());head=git(root,'rev-parse','--verify','HEAD').decode().strip()
    branch=git(root,'symbolic-ref','-q','HEAD',ok=(0,1)).decode().strip()
    index_path=Path(git(root,'rev-parse','--path-format=absolute','--git-path','index').decode().strip())
    index=index_path.read_bytes() if index_path.exists() else b''
    changed=paths(root);files={p:image(path_at(root,p)) for p in changed}
    with tempfile.TemporaryDirectory(prefix='herdr-transfer-index-') as temp:
        index_copy=Path(temp)/'index';index_copy.write_bytes(index);env={'GIT_INDEX_FILE':str(index_copy)}
        # Refresh only the temporary index; original index bytes remain untouched.
        staged=git(root,'write-tree',env=env).decode().strip()
        # Rebuild without cached stat entries. Copying an index gives it a newer
        # mtime and can hide same-size edits made in the original racy timestamp.
        index_copy.unlink();git(root,'read-tree',staged,env=env)
        staged_paths=set(os.fsdecode(p) for p in git(root,'ls-files','-z',env=env).split(b'\0') if p)
        updates=[p for p in changed if p in staged_paths or os.path.lexists(path_at(root,p))]
        for start in range(0,len(updates),100):git(root,'add','-A','--',*updates[start:start+100],env=env)
        working=git(root,'write-tree',env=env).decode().strip()
    out={'root':root,'head':head,'branch':branch,'indexPath':str(index_path),'index':base64.b64encode(index).decode(),
         'files':files,'stagedTree':staged,'workTree':working}
    out['token']=digest(json.dumps(out,sort_keys=True).encode());return out

def commit_tree(root,tree,parent=None):
    env={'GIT_AUTHOR_NAME':'Herdr transfer','GIT_AUTHOR_EMAIL':'transfer@localhost','GIT_COMMITTER_NAME':'Herdr transfer','GIT_COMMITTER_EMAIL':'transfer@localhost'}
    return git(root,'commit-tree',tree,*(['-p',parent] if parent else []),data=b'Herdr transfer snapshot\n',env=env).decode().strip()

def merge_tree(root,base,ours,theirs):
    # Explicit common base prevents destination history from changing patch meaning.
    a=commit_tree(root,ours,base);b=commit_tree(root,theirs,base)
    p=subprocess.run(['git','merge-tree','--write-tree','--messages','-z','--merge-base='+base,a,b],cwd=root,capture_output=True,timeout=60)
    if p.returncode not in (0,1):raise ValueError(p.stderr.decode('utf-8','replace'))
    tree=p.stdout.split(b'\0',1)[0].decode().strip()
    return tree,p.returncode==1

def tree_image(root,tree,path):
    entry=git(root,'ls-tree','-z',tree,'--',path).split(b'\0')[0]
    if not entry:return None
    mode,kind,oid=entry.split(b'\t',1)[0].split()
    if kind!=b'blob':raise ValueError('Submodule transfers require explicit handling: '+path)
    data=git(root,'cat-file','blob',oid.decode())
    return {'kind':'link' if mode==b'120000' else 'file','data':base64.b64encode(data).decode(),'mode':0o777 if mode==b'120000' else 0o755 if mode==b'100755' else 0o644}

def folder(record_id=None):
    base=Path.home()/'.cache/herdr-workbench-transfers';base.mkdir(mode=0o700,parents=True,exist_ok=True)
    if record_id is None:record_id=uuid.uuid4().hex
    if len(record_id)!=32 or any(c not in '0123456789abcdef' for c in record_id):raise ValueError('Invalid transfer ID')
    return base/record_id
def save(directory,record):
    directory.mkdir(mode=0o700,exist_ok=True);temp=directory/'record.next'
    temp.write_text(json.dumps(record,ensure_ascii=True));os.chmod(temp,0o600);temp.replace(directory/'record.json')

def prepare(source,destination):
    if Path(source).resolve()==Path(destination).resolve():return None
    common=lambda p:Path(git(p,'rev-parse','--path-format=absolute','--git-common-dir').decode().strip()).resolve()
    if common(source)!=common(destination):raise ValueError('Transfer must stay within one repository')
    src=snapshot(source);dst=snapshot(destination)
    if not src['files']:return None
    # Staged source delta is merged into destination's index, then unstaged delta
    # into destination's working content. Both original layers are retained.
    stage,stage_conflict=merge_tree(destination,src['head'],dst['stagedTree'],src['stagedTree'])
    work,work_conflict=merge_tree(destination,src['head'],dst['workTree'],src['workTree'])
    touched=set(src['files'])|set(dst['files'])
    touched.update(os.fsdecode(p) for p in git(destination,'diff-tree','--no-commit-id','--name-only','-r','-z',dst['workTree'],work,'--').split(b'\0') if p)
    before={p:image(path_at(destination,p)) for p in touched}
    for p in src['files']:
        if p not in dst['files'] and before[p] is not None and tree_image(destination,dst['workTree'],p) is None:
            raise ValueError('Destination contains an ignored/untracked collision; preserve or rename it first: '+p)
    target={p:tree_image(destination,work,p) for p in touched}
    # Untracked additions stay untracked unless their source/destination index had them.
    directory=folder();directory.mkdir(mode=0o700);conflict=stage_conflict or work_conflict
    record={'id':directory.name,'source':src,'destination':dst,'before':before,'target':target,'stageTree':stage,
      'state':'conflict' if conflict else 'prepared','written':[],'cleaned':[]}
    if conflict:
        resolution=directory/'resolution';resolution.mkdir(parents=True)
        for p,value in target.items():
            if value is not None:write_image(path_at(resolution,p),value)
        record['resolution']=str(resolution)
    save(directory,record)
    return {'id':directory.name,'state':record['state'],'resolution':record.get('resolution'),'source':source,'destination':destination}

def apply(record_id,resolved=False):
    directory=folder(record_id);record=json.loads((directory/'record.json').read_text())
    with (directory/'operation.lock').open('a') as operation:
        fcntl.flock(operation,fcntl.LOCK_EX|fcntl.LOCK_NB)
        record=json.loads((directory/'record.json').read_text())
        if record['state']=='complete':return {'id':record_id,'state':'complete'}
        src,dst=record['source'],record['destination']
        if record['state']=='conflict':
            if not resolved:return {'id':record_id,'state':'conflict','resolution':record['resolution']}
            # Explicit resolution files become unstaged; retain the destination index.
            resolution=Path(record['resolution'])
            for p in record['target']:
                value=image(path_at(resolution,p))
                if value and value['kind']=='file' and any(marker in base64.b64decode(value['data']) for marker in [b'<<<<<<<',b'=======',b'>>>>>>>']):raise ValueError('Resolve conflict markers before continuing')
                record['target'][p]=value
            record['stageTree']=dst['stagedTree'];record['state']='prepared';save(directory,record)
        # Hold both indexes during apply; other processes still own working files.
        locks=[]
        try:
            for path in sorted({src['indexPath'],dst['indexPath']}):
                lock=Path(path+'.lock')
                if lock.exists():
                    try:
                        owner=json.loads(lock.read_text());ours=owner.get('transfer')==record_id
                        if ours:
                            try:os.kill(owner['pid'],0)
                            except ProcessLookupError:lock.unlink()
                    except (ValueError,OSError,KeyError):pass
                fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
                os.write(fd,json.dumps({'transfer':record_id,'pid':os.getpid()}).encode());os.fsync(fd);locks.append((lock,fd))
            for side in [src,dst]:
                if git(side['root'],'rev-parse','HEAD').decode().strip()!=side['head'] or git(side['root'],'symbolic-ref','-q','HEAD',ok=(0,1)).decode().strip()!=side['branch']:raise ValueError('Checkout HEAD changed; originals retained')
            if record['state']=='prepared':
                if snapshot(src['root'])['token']!=src['token'] or snapshot(dst['root'])['token']!=dst['token']:raise ValueError('Changes edited since transfer was prepared; originals retained')
                record['state']='applying';save(directory,record)
            for p,target in record['target'].items():
                path=path_at(dst['root'],p)
                if p in record['written']:
                    if image(path)!=target:raise ValueError('Destination edited after transfer write: '+p)
                    continue
                current=image(path)
                if current!=record['before'][p] and current!=target:raise ValueError('Destination changed during transfer: '+p)
                if current!=target:write_image(path,target)
                record['written'].append(p);save(directory,record)
            # Destination index contains merged staged state. Preserve unrelated entries.
            with tempfile.TemporaryDirectory(prefix='herdr-transfer-apply-') as temp:
                index=Path(temp)/'index';env={'GIT_INDEX_FILE':str(index)}
                git(dst['root'],'read-tree',record['stageTree'],env=env)
                current=Path(dst['indexPath']).read_bytes()
                expected=base64.b64decode(dst['index'])
                if not record.get('indexApplied'):
                    if current!=expected and current!=base64.b64decode(record.get('destinationIndex','')):raise ValueError('Destination index changed; source retained')
                    next_bytes=index.read_bytes()
                    record['destinationIndex']=base64.b64encode(next_bytes).decode();save(directory,record)
                    atomic_index(Path(dst['indexPath']),next_bytes);record['indexApplied']=True;save(directory,record)
                elif current!=base64.b64decode(record['destinationIndex']):raise ValueError('Destination index edited after transfer; source retained')
            # Verify destination content before removing any source edits.
            for p,value in record['target'].items():
                if image(path_at(dst['root'],p))!=value:raise ValueError('Destination changed before source cleanup: '+p)
            if not record.get('sourceIndexCleaned'):
                source_index=Path(src['indexPath']).read_bytes()
                if source_index!=base64.b64decode(src['index']) and source_index!=base64.b64decode(record.get('sourceCleanIndex','')):raise ValueError('Source index changed; source edits retained')
            for p,expected in src['files'].items():
                if p in record['cleaned']:continue
                path=path_at(src['root'],p);base=tree_image(src['root'],src['head'],p)
                current=image(path)
                if current!=expected and current!=base:raise ValueError('Source edited during transfer; retained: '+p)
                if current!=base:write_image(path,base)
                record['cleaned'].append(p);save(directory,record)
            if not record.get('sourceIndexCleaned'):
                with tempfile.TemporaryDirectory(prefix='herdr-source-index-') as temp:
                    index=Path(temp)/'index';git(src['root'],'read-tree',src['head'],env={'GIT_INDEX_FILE':str(index)})
                    next_bytes=index.read_bytes();record['sourceCleanIndex']=base64.b64encode(next_bytes).decode();save(directory,record)
                    atomic_index(Path(src['indexPath']),next_bytes)
                record['sourceIndexCleaned']=True
            record['state']='complete';save(directory,record);return {'id':record_id,'state':'complete'}
        finally:
            for lock,fd in reversed(locks):os.close(fd);lock.unlink(missing_ok=True)

def atomic_index(path,data):
    fd,temp=tempfile.mkstemp(prefix='herdr-index-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as stream:stream.write(data);stream.flush();os.fsync(stream.fileno())
        os.replace(temp,path)
    finally:
        if os.path.exists(temp):os.unlink(temp)

def resolution(record_id,path=None,text=None,expected=None):
    directory=folder(record_id);record=json.loads((directory/'record.json').read_text())
    if record['state']!='conflict':raise ValueError('This transfer does not need conflict resolution')
    paths=sorted(record['target'])
    if path is None:path=paths[0] if paths else None
    if path not in paths:raise ValueError('Unknown resolution path')
    target=path_at(record['resolution'],path);current=image(target)
    token=digest(json.dumps(current,sort_keys=True).encode())
    if text is not None:
        if token!=expected:raise ValueError('Resolution file changed; reload before saving')
        if len(text.encode())>1024*1024:raise ValueError('Resolution exceeds editor limit')
        mode=current['mode'] if current else 0o644
        write_image(target,{'kind':'file','data':base64.b64encode(text.encode()).decode(),'mode':mode})
        current=image(target);token=digest(json.dumps(current,sort_keys=True).encode())
    def decoded(value):
        if value is None:return ''
        data=base64.b64decode(value['data'])
        if value['kind']!='file' or b'\0' in data or len(data)>1024*1024:return None
        try:return data.decode('utf-8')
        except UnicodeDecodeError:return None
    return {'id':record_id,'path':path,'paths':paths,'token':token,'text':decoded(current),
      'source':decoded(record['source']['files'].get(path)),'destination':decoded(record['before'].get(path)),
      'directory':record['resolution']}
