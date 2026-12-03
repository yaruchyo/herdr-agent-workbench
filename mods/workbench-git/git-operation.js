// GENERATED from ui/git-operation.js; run scripts/sync-workbench-ui.py.
import { shared, setShared } from 'herdr';

// Admission stays with the caller (staging can extend its existing operation).
// A repeated hold retains ownership; a late completion cannot unlock a newer job.
export function holdGitOperation(prefix, token = null) {
  token ||= `${prefix}-${Date.now()}-${Math.random()}`;
  setShared('agent-workbench.git-operation', token);
  setShared('agent-workbench.git-busy', true);
  return token;
}

export function releaseGitOperation(token) {
  if (!token || shared('agent-workbench.git-operation') !== token) return false;
  setShared('agent-workbench.git-operation', null);
  setShared('agent-workbench.git-busy', false);
  return true;
}
