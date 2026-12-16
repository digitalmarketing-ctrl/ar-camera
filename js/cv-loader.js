// Loads the bundled OpenCV.js (vendor/opencv.js) once and resolves with the ready `cv` object.
// Handles the three shapes OpenCV.js builds come in: ready object, object with
// onRuntimeInitialized, or a Promise / Emscripten thenable.
let cvPromise = null;

export function loadOpenCV(src = new URL('../vendor/opencv.js', import.meta.url).href) {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    const finish = (c) => {
      if (!c) return reject(new Error('OpenCV failed to load'));
      if (c.Mat) return resolve(c);
      if (c instanceof Promise) return c.then(finish, reject);
      if (typeof c.then === 'function') {
        // Emscripten thenable: wrap the module so resolving does not recurse into .then again
        return c.then((m) => { delete m.then; finish(m); });
      }
      c.onRuntimeInitialized = () => resolve(c);
    };
    if (window.cv) return finish(window.cv);
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => finish(window.cv);
    s.onerror = () => reject(new Error('Could not download the vision engine. Check your connection.'));
    document.head.appendChild(s);
  });
  return cvPromise;
}
