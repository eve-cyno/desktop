// Test fixture page of the type-icons mode (host/src/testmode-type-icons.ts). It reports values; the host gives every verdict.
'use strict';
const violations = [];
document.addEventListener('securitypolicyviolation', e => { violations.push(e.effectiveDirective); });
window.__ti = {
  // The answer of images.typeIcon as a string: the data: URL, 'null', or 'error:<name>'.
  icon: typeId => eveCyno.images.typeIcon({ typeId }).then(v => (v === null ? 'null' : String(v)), e => `error:${e && e.name}`),
  // An <img> with that URL in this page, under its CSP: its naturalWidth once loaded, -1 when it failed.
  decode: url => new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth);
    img.onerror = () => resolve(-1);
    img.src = url;
    document.body.appendChild(img);
  }),
  violations: () => violations.join(','),
};
