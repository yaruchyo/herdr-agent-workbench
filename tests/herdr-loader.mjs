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
  export const readTextFile = (...args) => globalThis.testHerdr.readTextFile(...args);
  export const agents = () => globalThis.testHerdr.agents;
  export const knownAgents = (...args) => globalThis.testHerdr.knownAgents(...args);
  export const hc = (...args) => globalThis.testHerdr.hc(...args);
  export const theme = () => ({});
  export const checking = () => false;
  export const nextCommand = () => new Promise(() => {});
  export const spaces = () => [];
  export const panes = () => [];
  export const focused = () => null;
  export const props = () => ({});
  export const closeOverlay = () => {};
  export const notify = () => {};
  export const watchFolder = () => { throw Error('Unexpected folder watch in unit test'); };
`;
// Panel modules import these at load; tests call controller methods, not render.
const ui = `
  const none = () => { throw Error("Use the native fixture for rendering"); };
  export const div = none, svg = none, image = none, Background = {}, PathBuilder = {}, View = class {};
  export const h_flex = none, v_flex = none, h_resizable = none, v_resizable = none, resizable_panel = none,
    v_virtual_list = none, InputState = {}, Input = {}, ScrollHandle = {}, Popup = {},
    VirtualListScrollHandle = {}, Scrollbar = {}, TextareaState = {}, Textarea = {};
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'herdr') return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    if (specifier === 'gpui-kit' || specifier === 'gpui-base') return {url:'data:text/javascript,'+encodeURIComponent(ui),shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
