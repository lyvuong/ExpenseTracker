// Bundles the reader with the app's TypeScript scanner into one file.
// Packages stay outside the bundle and load from node_modules.
export default {
  build: {
    ssr: 'reader.mjs',
    outDir: 'dist',
    target: 'node22',
    // Named because the scanner in ../src has no node_modules of its own to find it in.
    rolldownOptions: { external: ['tesseract.js'] }
  }
};
