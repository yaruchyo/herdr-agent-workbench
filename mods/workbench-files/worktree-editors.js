// GENERATED from ui/worktree-editors.js; run scripts/sync-workbench-ui.py.
// Mods share one JS VM. Keep editor-owned buffers paused across a confirmed
// checkout removal, reusing the Project file-operation lifecycle (no retained cx).
const editors=()=>globalThis[Symbol.for('herdr.workbench.editors')]??=new Set();
export const registerWorktreeEditor=editor=>editors().add(editor);
export const unregisterWorktreeEditor=editor=>editors().delete(editor);
export async function prepareWorktreeEditors(paths,on,cx){
  const prepared=[];
  try{
    for(const editor of editors())if(!editor.closed){
      const operation=await editor.beginFileOperation(paths,on,cx);
      prepared.push({editor,operation});
    }
    return prepared;
  }catch(error){finishWorktreeEditors(prepared,[],cx);throw error;}
}
export function finishWorktreeEditors(prepared,removed,cx){
  for(const {editor,operation} of prepared){
    try{for(const path of removed)editor.applyFileOperation(operation,path,null);}
    finally{editor.endFileOperation(operation,cx);}
  }
}
