/* Load a tool's browser script into a sandbox so its pure functions can be tested in Node.
   The DOM is stubbed out: the scripts only touch it inside event handlers. */
import { readFileSync } from "node:fs";
import vm from "node:vm";

export function loadScript(path) {
  const context = vm.createContext({
    window: { location: { hash: "", pathname: "/", search: "" } },
    document: { addEventListener() {}, getElementById() { return null; } },
    history: { replaceState() {} },
    navigator: {},
    console,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    btoa,
    atob,
    Uint8Array
  });
  vm.runInContext(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), context, { filename: path });
  return context;
}
