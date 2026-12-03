import { ServiceDiscovery } from "./services-discovery.js";
import { serviceRows } from "./services-model.js";

// The view's single entry point for services.
export function createServices({exec}) {
  const discovery = new ServiceDiscovery(exec);
  return {
    scan: () => discovery.scan(),
    open: url => discovery.open(url),
    rows: state => serviceRows(discovery.processes, state),
    get error() { return discovery.error; },
  };
}
