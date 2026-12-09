import './jszip-3.10.1.min.js';

const JSZip = globalThis.JSZip;

if (!JSZip) {
  throw new Error('Vendored JSZip failed to initialize.');
}

export default JSZip;
