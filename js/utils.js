// Shared Security (escHtml + DOMParser SVG Allowlist Sanitizer), Monaco Renderer, Calibrated ISA-101 MAI, Blob Download & Web Audio Chime

export function escHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ALLOWED_SVG_TAGS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'defs', 'lineargradient', 'radialgradient', 'stop', 'title',
  'desc', 'clippath', 'pattern', 'marker',
]);

const ALLOWED_SVG_ATTRS = new Set([
  'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'd', 'points', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'transform',
  'font-size', 'font-family', 'font-weight', 'text-anchor', 'dominant-baseline',
  'id', 'class', 'offset', 'stop-color', 'stop-opacity', 'xmlns', 'preserveaspectratio',
]);

export function sanitizeSvg(rawSvg) {
  const warnings = [];
  let strippedCount = 0;
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    return { ok: false, cleanSvg: '', strippedCount: 0, warnings: ['Empty SVG input'] };
  }
  if (typeof DOMParser === 'undefined') {
    return { ok: false, cleanSvg: '', strippedCount: 0, warnings: ['DOMParser unavailable in non-browser environment'] };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    return { ok: false, cleanSvg: '', strippedCount: 0, warnings: ['XML parse error: malformed SVG rejected'] };
  }

  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') {
    return { ok: false, cleanSvg: '', strippedCount: 0, warnings: ['Root element must be <svg>'] };
  }

  function scrubNode(node) {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === 1) {
        const tag = child.tagName.toLowerCase();
        if (!ALLOWED_SVG_TAGS.has(tag)) {
          warnings.push(`Blocked disallowed element <${tag}>`);
          strippedCount += 1;
          node.removeChild(child);
          continue;
        }
        const attrs = Array.from(child.attributes);
        for (const attr of attrs) {
          const name = attr.name.toLowerCase();
          const val = (attr.value || '').trim();
          if (name.startsWith('on') || !ALLOWED_SVG_ATTRS.has(name)) {
            warnings.push(`Stripped disallowed attribute "${attr.name}" on <${tag}>`);
            strippedCount += 1;
            child.removeAttribute(attr.name);
            continue;
          }
          if (/javascript:|data:|vbscript:|expression\s*\(/i.test(val) || /url\s*\(\s*['"]?(?!#)/i.test(val)) {
            warnings.push(`Blocked dangerous URI/value in "${attr.name}" on <${tag}>`);
            strippedCount += 1;
            child.removeAttribute(attr.name);
          }
        }
        scrubNode(child);
      } else if (child.nodeType === 8) {
        node.removeChild(child);
      }
    }
  }

  for (const attr of Array.from(root.attributes)) {
    const name = attr.name.toLowerCase();
    const val = (attr.value || '').trim();
    if (name.startsWith('on') || !ALLOWED_SVG_ATTRS.has(name)) {
      warnings.push(`Stripped disallowed root attribute "${attr.name}"`);
      strippedCount += 1;
      root.removeAttribute(attr.name);
    } else if (/javascript:|data:|vbscript:|expression\s*\(/i.test(val) || /url\s*\(\s*['"]?(?!#)/i.test(val)) {
      warnings.push(`Blocked dangerous root URI/value in "${attr.name}"`);
      strippedCount += 1;
      root.removeAttribute(attr.name);
    }
  }
  scrubNode(root);

  const serializer = new XMLSerializer();
  return { ok: true, cleanSvg: serializer.serializeToString(root), strippedCount, warnings };
}

export function renderMonaco(lines, diffFlags = {}) {
  return lines.map((raw, idx) => {
    const ln = idx + 1;
    const flag = diffFlags[ln] || '';
    const gutter = flag === 'add' ? '+' : flag === 'del' ? '-' : flag === 'mod' ? '~' : ' ';
    const esc = escHtml(raw)
      .replace(/(&quot;(?:\\.|[^&])*?&quot;)(\s*:)/g, '<span class="syn-k">$1</span>$2')
      .replace(/(:\s*)(&quot;(?:\\.|[^&])*?&quot;)/g, '$1<span class="syn-s">$2</span>')
      .replace(/(:\s*)(-?\d+(?:\.\d+)?)/g, '$1<span class="syn-n">$2</span>')
      .replace(/(:\s*)(true|false|null)/g, '$1<span class="syn-b">$2</span>');
    return `<div class="m-line ${flag}"><span class="m-ln">${ln}</span><span class="m-gt">${gutter}</span><span class="m-code">${esc}</span></div>`;
  }).join('');
}

// Calibrated ISA-101 Moving Analog Indicator (MAI) with triangular top caret & optional 0%/85%/100% scale ticks
export function renderMAI(value, min, max, normLow, normHigh, critHigh, showScale = false, idPrefix = '') {
  const clamp = (v) => Math.max(0, Math.min(100, ((v - min) / Math.max(1e-6, max - min)) * 100));
  const pos = clamp(value);
  const nL = clamp(normLow);
  const nH = clamp(normHigh);
  const cH = critHigh !== undefined ? clamp(critHigh) : 95;
  const cls = (critHigh !== undefined && value >= critHigh) ? 'crit' : (value > normHigh || value < normLow) ? 'warn' : '';
  const ptrId = idPrefix ? ` id="${escHtml(idPrefix)}-ptr"` : '';
  const trackId = idPrefix ? ` id="${escHtml(idPrefix)}-track"` : '';
  const scaleHtml = showScale ? `
    <div class="mai-scale num">
      <span>0%</span>
      <span style="left:85%;position:absolute;transform:translateX(-50%);">85%</span>
      <span>100%</span>
    </div>` : '';
  return `<div class="mai-wrap">
    <div class="mai-track"${trackId} title="Range ${min}..${max} | Normal ${normLow}..${normHigh} | Live ${value}">
      <div class="mai-normal" style="left:${nL.toFixed(1)}%;width:${Math.max(4, nH - nL).toFixed(1)}%;"></div>
      <div class="mai-warn-zone" style="left:${nH.toFixed(1)}%;width:${Math.max(2, cH - nH).toFixed(1)}%;"></div>
      <div class="mai-crit-zone" style="left:${cH.toFixed(1)}%;width:${Math.max(2, 100 - cH).toFixed(1)}%;"></div>
      <div class="mai-pointer ${cls}"${ptrId} style="left:${pos.toFixed(1)}%;"></div>
    </div>
    ${scaleHtml}
  </div>`;
}

// Real Browser Blob File Download Helper (4-Format Reports)
export function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 250);
  if (typeof window !== 'undefined') {
    window.__ngxLastDownload = { filename, size: blob.size, mimeType, ts: Date.now() };
  }
  return { filename, size: blob.size };
}

// Zero-Asset Web Audio API Critical Alarm Annunciator Chime
let audioCtx = null;
export function playAlarmChime() {
  try {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return false;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const now = audioCtx.currentTime;
    const tones = [880, 660, 880];
    tones.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.11, now + i * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.14 + 0.12);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.13);
    });
    return true;
  } catch {
    return false;
  }
}

export { I18N, tr } from './i18n.js';
