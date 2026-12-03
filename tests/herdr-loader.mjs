// The helpers use only this narrow host boundary. Each test file owns its state.
import { registerHooks } from 'node:module';

const source = `
  export const shared = key => globalThis.testHerdr.state.get(key);
  export const setShared = (key, value) => globalThis.testHerdr.state.set(key, value);
  export const exec = (...args) => globalThis.testHerdr.exec(...args);
  export const run = (...args) => globalThis.testHerdr.run(...args);
  export const settings = () => globalThis.testHerdr.settings;
  export const window = () => globalThis.testHerdr.window;
  export const appHome = () => '/fixture-home';
  export const readTextFile = (...args) => globalThis.testHerdr.readTextFile(...args);
  export const agents = () => globalThis.testHerdr.agents;
  export const knownAgents = (...args) => globalThis.testHerdr.knownAgents(...args);
  export const hc = (...args) => globalThis.testHerdr.hc(...args);
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'herdr') return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    if (specifier === 'gpui-kit') return {url:'data:text/javascript,'+encodeURIComponent('export const div = () => { throw Error("Use the native fixture for rendering"); };'),shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
