// GENERATED from ui/python-helper.js; run scripts/sync-workbench-ui.py.
import { exec } from 'herdr';

// Callers own source loading, bootstrapping, flags, target and timeout.
export function pythonResult(stdout, fallback) {
  const result = JSON.parse(stdout);
  if (!result.ok) throw Error(result.error || fallback);
  return result;
}

export async function runPythonHelper(args, options, execute=exec) {
  const result = await execute('python3', args, options);
  if (result.code) throw Error(result.stderr || result.stdout);
  return pythonResult(result.stdout);
}
