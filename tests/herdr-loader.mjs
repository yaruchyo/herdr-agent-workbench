// The helpers use only this narrow host boundary. Each test file owns its state.
import { registerHooks } from 'node:module';

const source = `
  export const shared = key => globalThis.testHerdr.state.get(key);
  export const setShared = (key, value) => globalThis.testHerdr.state.set(key, value);
  export const exec = (...args) => globalThis.testHerdr.exec(...args);
  export const run = (...args) => globalThis.testHerdr.run(...args);
  export const settings = () => globalThis.testHerdr.settings;
  export const window = () => globalThis.testHerdr.window;
  export const layout = () => globalThis.testHerdr.layout;
  export const appHome = () => '/fixture-home';
  export const home = () => '/fixture-home';
  export const readTextFile = (...args) => globalThis.testHerdr.readTextFile(...args);
  export const writeTextFile = (...args) => globalThis.testHerdr.writeTextFile(...args);
  export const agents = () => globalThis.testHerdr.agents;
  export const knownAgents = (...args) => globalThis.testHerdr.knownAgents(...args);
  export const hc = (...args) => globalThis.testHerdr.hc(...args);
  export const theme = () => ({});
  export const checking = () => false;
  export const nextCommand = () => new Promise(() => {});
  export const spaces = () => globalThis.testHerdr.spaces || [];
  export const panes = () => globalThis.testHerdr.panes || [];
  export const terminals = () => globalThis.testHerdr.terminals || [];
  export const machines = () => globalThis.testHerdr.machines || [{name:null,layout:'ready'}];
  export const focused = () => globalThis.testHerdr.focused || null;
  export const pickFolder = () => { throw Error('Unexpected folder picker in unit test'); };
  export const openOverlay = () => {};
  export const props = () => ({});
  export const closeOverlay = () => {};
  export const notify = () => {};
  export const watchFolder = (...args) => globalThis.testHerdr.watchFolder(...args);
`;
// Native fixtures verify rendering; selected tests can record builder output too.
const ui = `
  const none = (...args) => {
    if(globalThis.testHerdr.element)return globalThis.testHerdr.element(...args);
    throw Error("Use the native fixture for rendering");
  };
  export const div = none, svg = none, image = none, Background = {}, PathBuilder = {}, View = class {}, TextView = {};
  export const h_flex = none, v_flex = none, h_resizable = none, v_resizable = none, resizable_panel = none,
    v_virtual_list = none, InputState = {}, Input = {}, ScrollHandle = {}, Popup = {},
    VirtualListScrollHandle = {}, Scrollbar = {}, TextareaState = {}, Textarea = {}, EditorState = {}, Editor = {};
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'herdr') return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    if (specifier === 'gpui-kit' || specifier === 'gpui-base') return {url:'data:text/javascript,'+encodeURIComponent(ui),shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
