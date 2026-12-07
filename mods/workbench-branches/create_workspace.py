"""Create one named branch/worktree per repository. No reset, force or cleanup."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

def inventory(root):
    out=[];current=None
    for value in git(root,'worktree','list','--porcelain','-z').split('\0'):
        if value.startswith('worktree '):current={'path':value[9:],'branch':'detached'};out.append(current)
        elif current is not None:
            if value.startswith('branch '):current['branch']=value[7:].removeprefix('refs/heads/')
            elif value.startswith('prunable'):current['unavailable']=True
    return out

SHARED=('.venv','node_modules')

def exclude(root,pattern):
    """Append to .git/info/exclude: local to this machine, shared by its worktrees, never committed."""
    path=Path(git(root,'rev-parse','--path-format=absolute','--git-common-dir'))/'info'/'exclude'
    lines=path.read_text().splitlines() if path.exists() else []
    if pattern not in lines:
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text('\n'.join([*lines,pattern])+'\n')

def exclude_worktrees(project):
    """Keep managed checkouts out of the enclosing repository's Commit view."""
    try:top=Path(git(project,'rev-parse','--show-toplevel')).resolve()
    except ValueError:return
    exclude(project,'/'+(Path(project).resolve()/'.worktrees').relative_to(top).as_posix()+'/')

def ignored(root,path):
    return subprocess.run(['git','check-ignore','-q','--',path],cwd=root).returncode==0

def link_shared(primary,worktree,extra=(),folders=('',)):
    """One environment per repository: symlink the primary's Git-ignored local
    configuration and installed packages into a worktree, so every worktree reads
    the same .env and uses the same .venv/node_modules. Never overwrites a file.

    Candidates: .env*, .venv and node_modules in each folder (repository root by
    default), plus extra paths. A candidate is linked at its shortest ignored
    prefix, e.g. build-runtime/node_modules/x links build-runtime/node_modules."""
    primary,worktree=Path(primary),Path(worktree)
    candidates=list(extra)
    for folder in folders:
        base=primary/folder
        candidates+=[(Path(folder)/name).as_posix() for name in SHARED]
        candidates+=[(Path(folder)/p.name).as_posix() for p in sorted(base.glob('.env*'))]
    linked=[]
    for candidate in dict.fromkeys(candidates):
        parts=Path(candidate).parts
        if not parts or '..' in parts or Path(candidate).is_absolute():continue
        for index in range(1,len(parts)+1):
            name=Path(*parts[:index]).as_posix();source=primary/name
            if not (source.exists() or source.is_symlink()):break
            if not ignored(primary,name):continue
            target=worktree/name
            # An ignored folder that also holds tracked files (e.g. `data` with a
            # committed spreadsheet) exists in the worktree: link inside it.
            if target.is_dir() and not target.is_symlink() and index<len(parts):continue
            if not (target.exists() or target.is_symlink()) and target.parent.is_dir():
                target.symlink_to(os.path.relpath(source,target.parent))
                # A directory pattern such as `.venv/` does not match the symlink itself.
                if not ignored(worktree,name):exclude(primary,'/'+name)
                linked.append(name)
            break
    return linked

def blocked_links(primary,worktree,paths):
    """Shared paths the worktree holds as its own separate file/folder instead of
    a link to the primary (never replaced automatically)."""
    blocked=[]
    for path in paths:
        source,target=Path(primary)/path,Path(worktree)/path
        if (source.exists() and target.exists()
                and not any(p.is_symlink() for p in [target,*target.parents][:len(Path(path).parts)])):
            blocked.append(path)
    return blocked

def checkout(request):
    project=Path(request['root']).resolve();name=request['name'];remote=request.get('remote',False)
    local_name=name.split('/',1)[1] if remote else name
    repos=request['repositories'];sources={m['repository']:m for m in request.get('sources',[]) if m.get('general')}
    if not repos:raise ValueError('Select repositories in Filter')
    git(repos[0]['root'],'check-ref-format','--branch',local_name)
    if local_name.startswith('-'):raise ValueError('Invalid branch')
    folder=project/'.worktrees'/local_name
    if not folder.resolve().is_relative_to((project/'.worktrees').resolve()):raise ValueError('Invalid workspace path')
    result={'id':'branch:'+local_name,'name':local_name,'root':str(folder),'projectRoot':str(project),'members':[],'errors':[],'transfers':[],'outcomes':[]}
    # Journal the coordinated operation before writes so timeouts/crashes never
    # erase knowledge of already-created checkouts or prepared transfers.
    cache=Path.home()/'.cache/herdr-workbench-checkouts';cache.mkdir(mode=0o700,parents=True,exist_ok=True)
    import uuid
    receipt=cache/(uuid.uuid4().hex+'.json');result['receipt']=str(receipt)
    def persist():
        temporary=receipt.with_suffix('.next');temporary.write_text(json.dumps(result));os.chmod(temporary,0o600);temporary.replace(receipt)
    plans=[]
    for repo in repos:
        root=Path(repo['root']).resolve()
        common=Path(git(root,'rev-parse','--path-format=absolute','--git-common-dir')).resolve()
        if str(common)!=repo['id']:raise ValueError('Repository changed: '+repo['name'])
        ref=('refs/remotes/' if remote else 'refs/heads/')+name
        found=git(root,'for-each-ref','--format=%(refname)',ref).splitlines()
        if ref not in found:result['outcomes'].append({'name':repo['name'],'state':'missing'});continue
        branch_exists='refs/heads/'+local_name in git(root,'for-each-ref','--format=%(refname)','refs/heads/'+local_name).splitlines()
        if remote and branch_exists:
            upstream=git(root,'for-each-ref','--format=%(upstream)','refs/heads/'+local_name)
            if upstream!=ref:raise ValueError(repo['name']+': local branch exists with a different upstream')
        matches=[t for t in inventory(root) if t['branch']==local_name]
        chosen=request.get('paths',{}).get(repo['id'])
        if len(matches)>1 and not chosen:raise ValueError(repo['name']+': select an exact checkout path; multiple worktrees match')
        tree=next((t for t in matches if t['path']==chosen),None) if chosen else (matches[0] if matches else None)
        if matches and not tree:raise ValueError('Requested checkout is not available')
        if tree and (tree.get('unavailable') or not Path(tree['path']).is_dir()):raise ValueError(repo['name']+': checkout is unavailable; repair/prune it explicitly')
        relative=root.relative_to(project) if root.is_relative_to(project) else Path(root.name+'-'+hashlib.sha256(str(root).encode()).hexdigest()[:8])
        dest=Path(tree['path']) if tree else folder/relative
        if not tree and dest.exists():raise ValueError('Checkout destination exists: '+str(dest))
        plans.append((repo,root,dest,tree,ref,branch_exists))
    plans.sort(key=lambda p:len(p[2].parts))
    result['state']='creating';persist()
    exclude_worktrees(project)
    for repo,root,dest,tree,ref,branch_exists in plans:
        try:
            if not tree:
                dest.parent.mkdir(parents=True,exist_ok=True)
                args=['worktree','add']
                if remote and not branch_exists:args+=['--track','-b',local_name]
                git(root,*args,str(dest),local_name if branch_exists else ref)
                link_shared(root,dest,request.get('links',()))
            if git(dest,'branch','--show-current')!=local_name:raise ValueError('Checkout branch changed during operation')
            result['members'].append({'repository':repo['id'],'name':repo['name'],'cwd':str(dest),'branch':local_name})
            result['outcomes'].append({'name':repo['name'],'state':'reused' if tree else 'created','path':str(dest)})
            persist()
        except Exception as error:result['errors'].append(repo['name']+': '+str(error));persist();break
    # General edits are prepared first; a conflict keeps both working copies intact.
    if result['members'] and request.get('carry',True):
        from transfer_changes import prepare,apply
        for member in result['members']:
            source=sources.get(member['repository'])
            if not source or source['cwd']==member['cwd']:continue
            # Ensure a general source still is this repository's main checkout.
            repo=next(r for r in repos if r['id']==member['repository'])
            primary=inventory(repo['root'])[0]['path']
            if Path(source['cwd']).resolve()!=Path(primary).resolve():raise ValueError('Portable source is not the general checkout')
            try:
                if git(member['cwd'],'branch','--show-current')!=local_name:raise ValueError('Destination branch changed before transfer')
                if source.get('branch') and git(source['cwd'],'branch','--show-current')!=source['branch']:raise ValueError('General checkout branch changed before transfer')
                transfer=prepare(source['cwd'],member['cwd'])
                if transfer:result['transfers'].append(transfer);persist()
            except Exception as error:result['errors'].append(member['name']+': '+str(error))
        if not result['errors'] and all(t['state']=='prepared' for t in result['transfers']):
            for transfer in result['transfers']:
                try:transfer.update(apply(transfer['id']));persist()
                except Exception as error:result['errors'].append(str(error));persist();break
    # Reused sets can be spread over directories. Keep a launch root only when
    # every member belongs to the same recognized workspace directory.
    if result['members']:
        paths=[Path(m['cwd']).resolve() for m in result['members']]
        if all(p==project or p.is_relative_to(project) and '.worktrees' not in p.relative_to(project).parts for p in paths):result['root']=str(project)
        elif not all(p==folder or p.is_relative_to(folder) for p in paths):
            common=Path(os.path.commonpath(paths))
            result['root']=str(common) if '.worktrees' in common.parts else None
    result['state']='pending' if result['errors'] or any(t['state']!='complete' for t in result['transfers']) else 'complete';persist()
    return result

def git(root,*args):
    result=subprocess.run(['git','--no-optional-locks',*args],cwd=root,text=True,capture_output=True,timeout=60,
                          env={**os.environ,'GIT_TERMINAL_PROMPT':'0'})
    if result.returncode:
        raise ValueError(result.stderr.strip() or result.stdout.strip())
    return result.stdout.rstrip('\n')

def create(request):
    project=Path(request['root']).resolve();name=request['name'].strip()
    repos=request['repositories']
    if not repos:raise ValueError('Select repositories in Filter first')
    git(repos[0]['root'],'check-ref-format','--branch',name)
    if name.startswith('-') or name=='HEAD':raise ValueError('Choose a branch name')
    # Preserve branch slashes without permitting filesystem traversal/collisions.
    folder=project/'.worktrees'/name
    if not folder.resolve().is_relative_to((project/'.worktrees').resolve()):raise ValueError('Invalid workspace name')
    if folder.exists():raise ValueError('Workspace directory already exists: '+str(folder))
    plans=[]
    for repo in repos:
        root=Path(repo['root']).resolve()
        common=Path(git(root,'rev-parse','--path-format=absolute','--git-common-dir')).resolve()
        if str(common)!=repo['id']:raise ValueError('Repository identity changed: '+repo['name'])
        refs=git(root,'for-each-ref','--format=%(refname)','refs/heads/'+name).splitlines()
        if 'refs/heads/'+name in refs:raise ValueError(repo['name']+': branch already exists: '+name)
        sources=request.get('from',{})
        if sources and repo['id'] not in sources:raise ValueError(repo['name']+': selected source branch does not exist')
        start=sources.get(repo['id'],'HEAD')
        sha=git(root,'rev-parse','--verify',start+'^{commit}')
        if repo.get('expected') and sha!=repo['expected']:raise ValueError(repo['name']+': source branch changed; refresh and retry')
        relative=root.relative_to(project) if root.is_relative_to(project) else Path(root.name+'-'+hashlib.sha256(str(root).encode()).hexdigest()[:8])
        destination=folder/relative
        plans.append((repo,root,destination,sha))
    # The outer repository, if included, must be checked out before its children.
    plans.sort(key=lambda p:len(p[2].parts))
    result={'id':'branch:'+name,'name':name,'root':str(folder),'members':[],'errors':[]}
    exclude_worktrees(project)
    for repo,root,destination,sha in plans:
        try:
            destination.parent.mkdir(parents=True,exist_ok=True)
            git(root,'worktree','add','-b',name,str(destination),sha)
            linked=link_shared(root,destination,request.get('links',()))
            result['members'].append({'repository':repo['id'],'name':repo['name'],'cwd':str(destination),'branch':name,'linked':linked})
        except Exception as error:
            result['errors'].append(repo['name']+': '+str(error))
            break
    if not result['errors'] and request.get('sources'):
        return checkout({**request,'action':'checkout','carry':True})
    return result

def check_branch_deletion(root,name,ref):
    trees=[t for t in inventory(root) if t['branch']==name]
    if trees:raise ValueError('Branch is checked out in: '+', '.join(t['path'] for t in trees)+'. Switch those checkouts to another branch or remove the linked worktrees first.')
    # Match branch -d's merge criterion: upstream when it resolves, else HEAD.
    tracked=git(root,'for-each-ref','--format=%(upstream)',ref)
    base=tracked if tracked and tracked in git(root,'for-each-ref','--format=%(refname)',tracked).splitlines() else 'HEAD'
    if ref not in git(root,'for-each-ref','--merged='+base,'--format=%(refname)',ref).splitlines():
        raise ValueError('Branch is not fully merged into '+base+'; merge it before deleting.')

def branch_operation(request):
    """Exact clicked refs across participating repos; never switches a worktree."""
    action=request['action'];name=request['name'];kind=request.get('kind','local')
    remote_delete=action in ('delete-remote','delete-remote-plan')
    if action not in ('update','push','push-plan','rename','delete','delete-remote','delete-remote-plan'):raise ValueError('Unknown branch action')
    if kind not in ('local','remote') or kind=='remote' and action!='update' and not remote_delete:raise ValueError('Action requires a local branch')
    if remote_delete and kind!='remote':raise ValueError('Select a remote branch to delete')
    prefix='refs/heads/' if kind=='local' else 'refs/remotes/';ref=prefix+name
    plans=[]
    if not request['repositories']:raise ValueError('No participating repositories')
    for repo in request['repositories']:
        root=Path(repo['root']).resolve()
        if str(Path(git(root,'rev-parse','--path-format=absolute','--git-common-dir')).resolve())!=repo['id']:
            raise ValueError(repo['name']+': repository identity changed')
        git(root,'check-ref-format',ref)
        old=git(root,'rev-parse','--verify',ref+'^{commit}')
        if repo.get('expected') and old!=repo['expected']:raise ValueError(repo['name']+': branch changed; refresh and retry')
        upstream=git(root,'for-each-ref','--format=%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',ref).split('\0')
        tracked,remote,destination=(upstream+['','',''])[:3]
        remotes=git(root,'remote').splitlines()
        if kind=='remote':
            remote=next((r for r in sorted(remotes,key=len,reverse=True) if name.startswith(r+'/')),None)
            if not remote:raise ValueError(repo['name']+': remote not found')
        urls=[]
        if remote_delete:
            branch=name[len(remote)+1:]
            if branch=='HEAD':raise ValueError('Cannot delete a remote HEAD alias')
            destination='refs/heads/'+branch
            git(root,'check-ref-format',destination)
            urls=git(root,'remote','get-url','--push','--all',remote).splitlines()
            if action=='delete-remote':
                target=request.get('targets',{}).get(repo['id'])
                if target!={'remote':remote,'branch':branch,'urls':urls}:
                    raise ValueError(repo['name']+': remote destination changed; reopen Delete Remote Branch')
        if action in ('push','push-plan'):
            override=request.get('targets',{}).get(repo['id'])
            if override:
                remote=override['remote'];destination='refs/heads/'+override['branch']
                if remote not in remotes:raise ValueError(repo['name']+': remote not configured')
            if remote and remote!='.' and remote not in remotes:raise ValueError(repo['name']+': remote not configured')
            if destination:git(root,'check-ref-format',destination)
            if destination and not destination.startswith('refs/heads/'):raise ValueError('Push destination must be a branch')
            if action=='push' and (not remote or not destination):raise ValueError(repo['name']+': choose a push destination')
        if action=='update' and kind=='local' and not tracked:raise ValueError(repo['name']+': no upstream configured; push with an upstream first')
        if action=='rename':
            new=request['newName'].strip()
            git(root,'check-ref-format','refs/heads/'+new)
            if new.startswith('-') or new==name:raise ValueError('Choose a different valid branch name')
            if 'refs/heads/'+new in git(root,'for-each-ref','--format=%(refname)','refs/heads/'+new).splitlines():raise ValueError(repo['name']+': destination branch already exists')
        if action=='delete':
            try:check_branch_deletion(root,name,ref)
            except Exception as error:raise ValueError(repo['name']+': '+str(error)) from error
        plans.append({'repo':repo,'root':root,'old':old,'remote':remote,'destination':destination,'upstream':tracked,'remotes':remotes,'urls':urls})
    if action=='delete-remote-plan':
        return {'destinations':[{'repository':p['repo']['id'],'name':p['repo']['name'],'remote':p['remote'],
          'branch':p['destination'].removeprefix('refs/heads/'),'urls':p['urls']} for p in plans]}
    if action=='push-plan':
        return {'destinations':[{'repository':p['repo']['id'],'name':p['repo']['name'],'remote':p['remote'],
          'branch':p['destination'].removeprefix('refs/heads/'),'remotes':p['remotes']} for p in plans]}
    results=[]
    for p in plans:
        repo,root=p['repo'],p['root']
        try:
            if git(root,'rev-parse','--verify',ref+'^{commit}')!=p['old']:raise ValueError('Branch changed; refresh and retry')
            if action=='delete-remote':
                if git(root,'remote','get-url','--push','--all',p['remote']).splitlines()!=p['urls']:
                    raise ValueError('Remote destination changed; reopen Delete Remote Branch')
                # Adapted from Git Graph's deleteRemoteBranch action (see NOTICE).
                # Delete only the confirmed branch tip, even if the server moved
                # since the graph's last fetch. Local branches/worktrees stay put.
                git(root,'-c','push.followTags=false','push','--no-follow-tags','--no-recurse-submodules',
                    '--force-with-lease='+p['destination']+':'+p['old'],'--delete','--',p['remote'],p['destination'])
            elif action=='delete':
                check_branch_deletion(root,name,ref)
                git(root,'branch','-d','--',name)
            elif action=='rename':
                trees=[t for t in inventory(root) if t['branch']==name]
                if any(t.get('unavailable') or not Path(t['path']).is_dir() for t in trees):raise ValueError('Branch checkout unavailable; repair it before renaming')
                git(root,'branch','-m',name,request['newName'].strip())
            elif action=='push':
                if not p['destination'].startswith('refs/heads/'):raise ValueError('Push destination must be a branch')
                git(root,'-c','push.followTags=false','push','--no-follow-tags','--set-upstream','--',p['remote'],ref+':'+p['destination'])
            else:
                if p['remote']!='.':git(root,'fetch','--prune',p['remote'])
                if kind=='local':
                    if git(root,'rev-parse','--verify',ref+'^{commit}')!=p['old']:raise ValueError('Branch changed during fetch')
                    target=git(root,'rev-parse','--verify',p['upstream']+'^{commit}')
                    ancestor=git(root,'merge-base',p['old'],target)
                    if ancestor==target:
                        results.append({'repository':repo['id'],'name':repo['name'],'ok':True,'state':'up-to-date'});continue
                    if ancestor!=p['old']:raise ValueError('Branch diverged; merge or rebase is required')
                    trees=[t for t in inventory(root) if t['branch']==name]
                    if len(trees)>1:raise ValueError('Branch has multiple checkouts; update requires one unambiguous worktree')
                    if trees:
                        tree=trees[0];cwd=tree['path']
                        if tree.get('unavailable') or not Path(cwd).is_dir():raise ValueError('Checkout unavailable')
                        if git(cwd,'branch','--show-current')!=name or git(cwd,'rev-parse','HEAD')!=p['old']:raise ValueError('Checkout changed during update')
                        # Git preserves compatible staged/unstaged edits and refuses
                        # overlapping edits. Explicitly disable configured autostash.
                        git(cwd,'-c','merge.autostash=false','merge','--ff-only','--no-autostash',target)
                    else:
                        git(root,'update-ref','-m','Herdr: fast-forward '+name,ref,target,p['old'])
            results.append({'repository':repo['id'],'name':repo['name'],'ok':True,'state':{'rename':'renamed','push':'pushed','update':'updated','delete':'deleted','delete-remote':'deleted'}[action]})
        except Exception as error:
            results.append({'repository':repo['id'],'name':repo['name'],'ok':False,'error':str(error)})
            break
    return {'results':results}

if __name__=='__main__':
    try:
        request=json.loads(sys.argv[1]);action=request.get('action','create')
        if action in ('update','push','push-plan','rename','delete','delete-remote','delete-remote-plan'):
            print(json.dumps({'ok':True,**branch_operation(request)}))
        elif action=='recover':
            from transfer_changes import folder
            records=[]
            for path in sorted((Path.home()/'.cache/herdr-workbench-checkouts').glob('*.json'),key=lambda p:p.stat().st_mtime,reverse=True):
                record=json.loads(path.read_text())
                if record.get('projectRoot')!=str(Path(request['root']).resolve()):continue
                for item in record.get('transfers',[]):
                    saved=folder(item['id'])/'record.json'
                    if saved.exists():item['state']=json.loads(saved.read_text())['state']
                if any(t['state']!='complete' for t in record.get('transfers',[])):records.append(record)
            print(json.dumps({'ok':True,'pending':records[:20]}))
        elif action=='resolution':
            from transfer_changes import resolution
            print(json.dumps({'ok':True,'resolution':resolution(request['id'],request.get('path'),request.get('text'),request.get('expected'))}))
        elif action=='resume':
            from transfer_changes import apply
            results=[]
            for record in request['transfers']:results.append(apply(record['id'],request.get('resolved',False)))
            print(json.dumps({'ok':True,'transfers':results}))
        else:print(json.dumps({'ok':True,'workspace':checkout(request) if action=='checkout' else create(request)}))
    except Exception as error:print(json.dumps({'ok':False,'error':str(error)}))
