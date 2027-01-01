export function getCurrentWindow() {
  return {
    isFullscreen: async () => false,
    onResized: async () => () => {},
    minimize: async () => {},
    toggleMaximize: async () => {},
    close: async () => {},
    startResizeDragging: async () => {},
    setFullscreen: async () => {},
  };
}
