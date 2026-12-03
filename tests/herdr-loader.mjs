// The helpers use only this narrow host boundary. Each test file owns its state.
import { registerHooks } from 'node:module';

const source = `
  export const shared = key => globalThis.testHerdr.state.get(key);
  export const setShared = (key, value) => globalThis.testHerdr.state.set(key, value);
  export const exec = (...args) => globalThis.testHerdr.exec(...args);
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'herdr') return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
    return nextResolve(specifier,context);
  },
});
