import { encodeImage } from './gif-image.js';

onmessage = ({ data: { id, rgba, w, h, options } }) => {
  try {
    const r = encodeImage(rgba, w, h, options);
    postMessage({ id, ...r }, [r.data.buffer, r.table.buffer]);
  } catch (e) {
    postMessage({ id, error: String(e?.message || e) });
  }
};
