import { Window } from "happy-dom";

const storageWindow = new Window({ url: "http://localhost" });
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storageWindow.localStorage
});
