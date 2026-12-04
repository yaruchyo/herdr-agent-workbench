"""Structured read-only Git history, refs, worktrees and historical diffs."""
import json
import os
from pathlib import Path
import subprocess
import sys

def git(root,*args,ok=(0,),data=None):
    p=subprocess.run(['git','--no-optional-locks','--literal-pathspecs','-c','core.fsmonitor=false',*args],
                     cwd=root,input=data,capture_output=True,timeout=45)
    if p.returncode not in ok:raise ValueError(p.stderr.decode('utf-8','replace').strip() or 'Git failed')
    return p.stdout

def worktrees(root):
    result=[];current=None
    for item in git(root,'worktree','list','--porcelain','-z').decode().split('\0'):
        if item.startswith('worktree '):current={'path':item[9:],'branch':'detached'};result.append(current)
        elif current is not None:
            if item.startswith('branch '):current['branch']=item[7:].removeprefix('refs/heads/')
            elif item.startswith('HEAD '):current['head']=item[5:]
            elif item.startswith('locked'):current['locked']=True;current['lockReason']=item[7:]
            elif item.startswith('prunable'):current['prunable']=True;current['reason']=item[9:]
            elif item=='bare':current['bare']=True
    for tree in result:
        tree['available']=os.path.isdir(tree['path']) and not tree.get('prunable') and not tree.get('bare')
        if tree['available']:
            try:
                status=git(tree['path'],'status','--porcelain=v1','-z','--no-renames','--untracked-files=all')
                tree['dirty']=len([x for x in status.split(b'\0') if x])
            except Exception as error:tree['statusError']=str(error)
    return result

def refs(root):
    fields='%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00%(upstream:track,nobracket)'
    result=[]
    for line in git(root,'for-each-ref','--format='+fields,'refs/heads','refs/remotes','refs/tags').decode().splitlines():
        full,oid,peeled,upstream,track=line.split('\0')
        kind='local' if full.startswith('refs/heads/') else 'remote' if full.startswith('refs/remotes/') else 'tag'
        name=full.split('/',2)[2]
        if kind=='remote' and name.endswith('/HEAD'):continue
        result.append({'full':full,'kind':kind,'name':name,'hash':peeled or oid,'upstream':upstream,'track':track})
    return result

def scan(repo,limit=300):
    root=repo['root'];common=str(Path(git(root,'rev-parse','--path-format=absolute','--git-common-dir').decode().strip()).resolve())
    if common!=repo['id']:raise ValueError('Repository identity changed')
    references=refs(root);trees=worktrees(root)
    tips=list(dict.fromkeys([r['hash'] for r in references]+[t['head'] for t in trees if t.get('head') and set(t['head'])!={'0'}]))
    commits=[]
    if tips:
        fmt='%H%x00%P%x00%ct%x00%an%x00%ae%x00%aI%x00%cI%x00%s'
        output=git(root,'log','--topo-order','-n',str(limit),'--format='+fmt,'-z','--stdin','--',
                   data=('\n'.join(tips)+'\n').encode())
        parts=output.split(b'\0');i=0
        while i+7<len(parts):
            h,parents,timestamp,name,email,date,commit_date,subject=parts[i:i+8];i+=8
            h=h.strip(b'\n')
            if not h:continue
            commits.append({'hash':h.decode(),'parents':parents.decode().split(),'timestamp':int(timestamp),'author':name.decode('utf-8','replace'),
                'email':email.decode('utf-8','replace'),'date':date.decode(),'commitDate':commit_date.decode(),'subject':subject.decode('utf-8','replace')})
    return {'repository':repo,'refs':references,'worktrees':trees,'commits':commits,'limited':len(commits)>=limit}

def changed_files(root,commit,parent=None):
    if parent:
        args=['diff','--name-status','-z','-M',parent,commit,'--']
    else:args=['diff-tree','--root','-r','--no-commit-id','--name-status','-z','-M',commit,'--']
    fields=git(root,*args).split(b'\0');out=[];i=0
    while i+1<len(fields) and fields[i]:
        status=fields[i].decode();old=fields[i+1].decode();i+=2;path=old
        if status.startswith(('R','C')):path=fields[i].decode();i+=1
        out.append({'status':status,'path':path,'oldPath':old})
    return out

def details(root,oid,parent=None):
    fmt='%H%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B'
    parts=git(root,'show','--no-patch','--format='+fmt,oid,'--').decode('utf-8','replace').split('\0',8)
    h,parents,author,email,date,committer,committer_email,commit_date,message=parts
    parents=parents.split()
    if parent and parent not in parents:raise ValueError('Invalid comparison parent')
    selected=parent or (parents[0] if parents else None)
    containing=git(root,'for-each-ref','--contains='+h,'--format=%(refname)','refs/heads','refs/remotes','refs/tags').decode().splitlines()
    raw=git(root,'cat-file','commit',h).split(b'\n\n',1)[0]
    signed=b'\ngpgsig ' in raw
    return {'hash':h,'parents':parents,'author':author,'email':email,'date':date,'committer':committer,'committerEmail':committer_email,
      'commitDate':commit_date,'message':message.rstrip('\n'),'containing':containing,'signature':'Present (not verified)' if signed else 'Unsigned',
      'parent':selected,'files':changed_files(root,h,selected)}

def signature(root,oid):
    h=git(root,'rev-parse','--verify',oid+'^{commit}').decode().strip()
    values=git(root,'show','--no-patch','--format=%G?%x00%GS%x00%GF',h,'--').decode('utf-8','replace').rstrip('\n').split('\0')
    states={'G':'Good signature','B':'Bad signature','U':'Good signature, unknown trust','X':'Expired signature','Y':'Expired key','R':'Revoked key','E':'Cannot verify signature','N':'Unsigned'}
    return {'status':states.get(values[0],values[0]),'signer':values[1] if len(values)>1 else '', 'fingerprint':values[2] if len(values)>2 else ''}

def diff(root,oid,parent,path,old_path=None):
    d=details(root,oid,parent)
    args=['diff','--no-ext-diff','--no-textconv','--no-color','-M',d['parent'],d['hash']] if d['parent'] else ['show','--format=','--no-ext-diff','--no-textconv','--no-color',d['hash']]
    text=git(root,*args,'--',*(list(dict.fromkeys([old_path or path,path])))).decode('utf-8','replace')
    return {'text':text[:1000000],'truncated':len(text)>1000000}

def main(request):
    action=request['action']
    if action=='scan':return scan(request['repository'],request.get('limit',300))
    if action=='worktrees':
        repo=request['repository']
        common=str(Path(git(repo['root'],'rev-parse','--path-format=absolute','--git-common-dir').decode().removesuffix('\n')).resolve())
        if common!=repo['id']:raise ValueError('Repository identity changed')
        return worktrees(repo['root'])
    if action=='details':return details(request['root'],request['hash'],request.get('parent'))
    if action=='signature':return signature(request['root'],request['hash'])
    if action=='diff':return diff(request['root'],request['hash'],request.get('parent'),request['path'],request.get('oldPath'))
    raise ValueError('Unknown Git data action')

if __name__=='__main__':
    try:print(json.dumps({'ok':True,'result':main(json.loads(sys.argv[1]))},ensure_ascii=True))
    except Exception as error:print(json.dumps({'ok':False,'error':str(error)}))
