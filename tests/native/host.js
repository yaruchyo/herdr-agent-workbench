// Only the copied fixture modules import this adapter. Live app state is isolated.
export * from 'herdr';
const state = new Map();
export const shared = key => state.get(key);
export const setShared = (key, value) => state.set(key, value);
export const checking = () => true;
export const window = () => ({active:true});
export const settings = () => ({zoom:1});
export const machines = () => state.get('fixture-machines') || [{name:null,layout:'ready'}];
export const run = () => {};
export const exec = async () => { throw Error('Native fixture cannot execute commands'); };
export const hc = exec;
export const readTextFile = exec;
export const writeTextFile = exec;
