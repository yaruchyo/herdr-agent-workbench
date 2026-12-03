// Desired checkbox state is independent of Git's last observed index state.
// One worker serializes writes. A newer click replaces an older intent, even
// while that older write or its verification read is still in flight.
export class StagingQueue {
  constructor(root, on, files) {
    this.root=root;this.on=on;this.version=0;this.targets=new Map();this.running=false;
    this.observe(files);
  }

  observe(files) { this.actual=new Map(files.map(file=>[file.path,file.staged])); }

  state(path) {
    const target=this.targets.get(path);
    return target ? target.add ? "all" : "none" : this.actual.get(path)||"none";
  }

  request(paths, add) {
    for(const path of paths) {
      if(this.state(path)===(add?"all":"none"))continue;
      this.targets.set(path,{add,version:++this.version});
    }
  }

  paint(files) {
    for(const file of files)file.staged=this.state(file.path);
  }

  nextBatch(limit=200) {
    const batch=[];
    for(const [path,target] of this.targets) {
      if((this.actual.get(path)||"none")===(target.add?"all":"none"))continue;
      if(batch.length&&batch[0].add!==target.add)continue;
      batch.push({path,...target});if(batch.length===limit)break;
    }
    return batch;
  }

  complete(batch) {
    for(const {path,add} of batch)this.actual.set(path,add?"all":"none");
  }

  verify(files, version) {
    this.observe(files);
    // Refresh results must never replace clicks received after that read began.
    for(const [path,target] of this.targets)if(target.version<=version)this.targets.delete(path);
  }
}
