declare module "@babel/preset-typescript" {
  const preset: unknown;
  export = preset;
}

declare module "@babel/preset-react" {
  const preset: unknown;
  export = preset;
}

declare module "@babel/plugin-transform-export-namespace-from" {
  const plugin: any;
  export = plugin;
}

declare module "@babel/plugin-transform-modules-commonjs" {
  const plugin: any;
  export = plugin;
}

// The server compiles against ES2022 libs without DOM; declare the WebAssembly
// value APIs the package-runtime worker uses.
declare const WebAssembly: {
  compile(bytes: Uint8Array): Promise<WebAssembly.Module>;
  instantiate(
    module: WebAssembly.Module,
    importObject?: Record<string, unknown>,
  ): Promise<WebAssembly.Instance>;
};
