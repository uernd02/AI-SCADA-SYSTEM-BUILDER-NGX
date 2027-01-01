// Pure 2D Vector Front Elevations for Control & Automation Catalog Devices
// (PLC, VFD, HMI, Servo Drive, Servo System, Electrical Energy Meter).
// STRICTLY PURE: zero I/O, zero DB, zero DOM, zero external dependencies.
// Matches the exact 148 x 122 drawing space, local gradient defs, and Studio animation anchors
// (#part-casing, #part-status-led, #part-rotor) of v2Symbols.mjs.

const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('');
const round = (n) => Number(n.toFixed(2));

function escText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clampLabel(text, maxLen) {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

// Shift a hex color slightly lighter or darker for authentic metallic/molded gradients
function shadeHex(hex, factor) {
  const clean = String(hex || '#3a4652').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const r = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(full.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function buildDefs(id, bodyHex, accentHex, panelHex) {
  const bTop = shadeHex(bodyHex, 1.24);
  const bMid = shadeHex(bodyHex, 1.0);
  const bBot = shadeHex(bodyHex, 0.72);

  const pTop = shadeHex(panelHex || bodyHex, 1.16);
  const pMid = shadeHex(panelHex || bodyHex, 0.96);
  const pBot = shadeHex(panelHex || bodyHex, 0.74);

  const aTop = shadeHex(accentHex, 1.2);
  const aMid = shadeHex(accentHex, 1.0);
  const aBot = shadeHex(accentHex, 0.75);

  return (
    `<linearGradient id="${id}-body" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${bTop}"/>` +
      `<stop offset="0.45" stop-color="${bMid}"/>` +
      `<stop offset="1" stop-color="${bBot}"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-panel" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="${pTop}"/>` +
      `<stop offset="0.5" stop-color="${pMid}"/>` +
      `<stop offset="1" stop-color="${pBot}"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-accent" x1="0" y1="0" x2="1" y2="0">` +
      `<stop offset="0" stop-color="${aTop}"/>` +
      `<stop offset="0.55" stop-color="${aMid}"/>` +
      `<stop offset="1" stop-color="${aBot}"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-metal" x1="0" y1="0" x2="1" y2="0">` +
      `<stop offset="0" stop-color="#525d66"/>` +
      `<stop offset="0.28" stop-color="#c4cdd2"/>` +
      `<stop offset="0.55" stop-color="#8b969e"/>` +
      `<stop offset="0.85" stop-color="#55616a"/>` +
      `<stop offset="1" stop-color="#3c464e"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-din" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#7c878f"/>` +
      `<stop offset="0.45" stop-color="#cfd6da"/>` +
      `<stop offset="1" stop-color="#58636b"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-glass" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#0d2233"/>` +
      `<stop offset="0.5" stop-color="#13344d"/>` +
      `<stop offset="1" stop-color="#091a28"/>` +
    `</linearGradient>` +
    `<linearGradient id="${id}-lcd" x1="0" y1="0" x2="0" y2="1">` +
      `<stop offset="0" stop-color="#96c9d8"/>` +
      `<stop offset="0.55" stop-color="#7db7c9"/>` +
      `<stop offset="1" stop-color="#5f99ad"/>` +
    `</linearGradient>`
  );
}

function makeHelpers(id) {
  const fill = (c) => {
    if (c === 'body' || c === 'panel' || c === 'accent' || c === 'metal' || c === 'din' || c === 'glass' || c === 'lcd') {
      return `url(#${id}-${c})`;
    }
    return c;
  };
  const rect = (x, y, w, h, c = 'body', rx = 0, stroke = '', sw = 0) =>
    `<rect x="${round(x)}" y="${round(y)}" width="${round(w)}" height="${round(h)}"` +
    (rx ? ` rx="${round(rx)}"` : '') +
    ` fill="${fill(c)}"` +
    (stroke ? ` stroke="${fill(stroke)}" stroke-width="${round(sw || 0.7)}"` : '') +
    '/>';
  const circle = (cx, cy, r, c = '#1f2933', stroke = '', sw = 0) =>
    `<circle cx="${round(cx)}" cy="${round(cy)}" r="${round(r)}" fill="${fill(c)}"` +
    (stroke ? ` stroke="${fill(stroke)}" stroke-width="${round(sw || 0.7)}"` : '') +
    '/>';
  const line = (x1, y1, x2, y2, c = '#475569', sw = 0.8) =>
    `<line x1="${round(x1)}" y1="${round(y1)}" x2="${round(x2)}" y2="${round(y2)}" stroke="${fill(c)}" stroke-width="${round(sw)}"/>`;
  const path = (d, c = 'none', stroke = '', sw = 0.8) =>
    `<path d="${d}" fill="${c === 'none' ? 'none' : fill(c)}"` +
    (stroke ? ` stroke="${fill(stroke)}" stroke-width="${round(sw)}" stroke-linejoin="round"` : '') +
    '/>';
  const text = (x, y, str, { size = 6, color = '#f8fafc', weight = '700', anchor = 'middle', family = 'sans-serif', letterSpacing = '' } = {}) =>
    `<text x="${round(x)}" y="${round(y)}" fill="${color}" font-family="${family}" font-size="${round(size)}" font-weight="${weight}" text-anchor="${anchor}"` +
    (letterSpacing ? ` letter-spacing="${letterSpacing}"` : '') +
    `>${escText(str)}</text>`;

  const dinRail = (w = 132, y = -26) =>
    rect(-w / 2, y, w, 12, 'din', 1, '#3b464f', 0.6) +
    rect(-w / 2 + 2, y + 2.4, w - 4, 7.2, '#434f59', 0.5) +
    repeat(Math.max(4, Math.floor(w / 18)), (i) => rect(-w / 2 + 7 + i * 17, y + 4.3, 9, 3.2, '#1d252c', 1.2));

  const screwStrip = (x, y, count, pitch = 6.2, blockColor = '#1f6a4a') =>
    rect(x - 2, y - 1, count * pitch + 2, 8, blockColor, 0.8, '#0f2920', 0.45) +
    repeat(count, (i) => {
      const sx = x + 1.1 + i * pitch;
      return circle(sx, y + 3, 1.9, '#b8c4cb', '#2a353d', 0.35) +
        line(sx - 1.2, y + 1.8, sx + 1.2, y + 4.2, '#2a353d', 0.55);
    });

  const ledRow = (x, y, count, pitch = 4.6, onPattern = [1, 1, 0, 1, 0, 1]) =>
    repeat(count, (i) => {
      const lit = onPattern[i % onPattern.length];
      return rect(x + i * pitch, y, 2.7, 1.9, lit ? '#22c55e' : '#2a343d', 0.4);
    });

  const rj45 = (x, y) =>
    rect(x, y, 9.5, 9, '#121a21', 0.8, '#667580', 0.55) +
    rect(x + 1.7, y + 1.6, 6.1, 4.8, '#080d12', 0.3) +
    rect(x + 3.1, y + 6.1, 3.3, 1.9, '#080d12', 0.2) +
    repeat(4, (i) => rect(x + 2.3 + i * 1.35, y + 2.1, 0.7, 2.4, '#d4a640')) +
    rect(x + 0.8, y + 0.7, 1.4, 1.1, '#22c55e') +
    rect(x + 7.3, y + 0.7, 1.4, 1.1, '#f59e0b');

  const vents = (x, y, w, count, pitch = 2.6, col = '#0d151c') =>
    repeat(count, (i) => rect(x, y + i * pitch, w, 1.35, col, 0.4));

  const statusLed = (cx, cy, r = 2.4) =>
    `<g id="part-status-led">` +
      circle(cx, cy, r + 0.9, '#111820') +
      circle(cx, cy, r, '#22c55e') +
      circle(cx - r * 0.3, cy - r * 0.3, r * 0.32, '#bbf7d0') +
    `</g>`;

  return { rect, circle, line, path, text, dinRail, screwStrip, ledRow, rj45, vents, statusLed };
}

function drawVfd(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 15);
  const form = v6.formFactor || 'vfd-compact';
  const isLight = form === 'vfd-abb';
  const brandTextColor = isLight ? '#ffffff' : '#f8fafc';
  const modelTextColor = isLight ? '#1e293b' : '#cbd5e1';

  // Rear heatsink fins peeking out left & right
  let out =
    h.rect(-42, -70, 84, 102, '#1c242c', 2.5, '#0b1015', 0.7) +
    repeat(20, (i) => h.rect(-45, -67 + i * 4.8, 90, 2.2, '#47545e', 0.4)) +
    // Main front molded enclosure
    h.rect(-34, -73, 68, 106, 'body', 3, '#1a232b', 0.8) +
    h.rect(-31.5, -70.5, 63, 101, 'panel', 2);

  // Top brand header bar
  out += h.rect(-31.5, -70.5, 63, 13.5, 'accent', 1.6);
  out += h.text(0, -61.5, brand.toUpperCase(), { size: 7.5, color: brandTextColor, weight: '800', letterSpacing: '0.6' });

  // Model plate directly beneath brand header
  out += h.rect(-28, -55, 56, 8.5, isLight ? '#e2e8f0' : '#16202a', 1);
  out += h.text(0, -48.7, model, { size: 5.5, color: modelTextColor, weight: '700', family: 'monospace' });

  if (form === 'vfd-siemens') {
    // Siemens SINAMICS V20 iconic built-in BOP LCD + 6-key dark pad
    out += h.rect(-26, -44, 52, 42, '#1d252c', 2, '#0d141a', 0.6);
    out += h.rect(-22, -40, 44, 16, 'lcd', 1.2, '#0d1c24', 0.5);
    out += h.text(-18, -33.5, 'Hz', { size: 4.2, color: '#13323d', weight: '700', anchor: 'start', family: 'monospace' });
    out += h.text(18, -28.5, '50.00', { size: 9.2, color: '#0b222b', weight: '800', anchor: 'end', family: 'monospace' });
    // 6-button Siemens BOP keypad (M, OK, ▲, ▼, GREEN I, RED O)
    const keys = [
      [-18, -20, '#334155', 'M'],
      [-5, -20, '#334155', 'OK'],
      [8, -20, '#334155', '▲'],
      [-18, -11, '#16a34a', 'I'],
      [-5, -11, '#dc2626', 'O'],
      [8, -11, '#334155', '▼'],
    ];
    for (const [kx, ky, kc, kl] of keys) {
      out += h.rect(kx, ky, 10.5, 6.8, kc, 1.1, '#0f172a', 0.4);
      out += h.text(kx + 5.25, ky + 5, kl, { size: 4.4, color: '#f8fafc', weight: '700' });
    }
  } else if (form === 'vfd-abb') {
    // ABB ACS380 white housing + charcoal icon keypad + 4-way navigation ring
    out += h.rect(-26, -44, 52, 43, '#2b343d', 2, '#141b22', 0.6);
    out += h.rect(-21, -40, 42, 16, '#dbeafe', 1.2, '#1e293b', 0.5);
    out += h.text(0, -29.5, '50.0 Hz', { size: 8, color: '#0f172a', weight: '800', family: 'monospace' });
    // 4-way nav pad + Loc/Rem + Start/Stop
    out += h.circle(0, -13, 8.5, '#3b4652', '#1e293b', 0.5);
    out += h.circle(0, -13, 3.2, '#64748b');
    out += h.rect(-22, -19, 9.5, 5.5, '#16a34a', 1);
    out += h.rect(-22, -11.5, 9.5, 5.5, '#dc2626', 1);
    out += h.rect(12.5, -19, 9.5, 5.5, '#475569', 1);
    out += h.rect(12.5, -11.5, 9.5, 5.5, '#475569', 1);
  } else {
    // Compact Industrial VFD (Delta VFD-L, HOLIP, Kinco, SINEE, WECON): red 7-seg LED + rotary potentiometer knob
    out += h.rect(-26, -44, 52, 42, '#161f28', 2, '#0a1016', 0.6);
    // Glowing red 7-segment display
    out += h.rect(-22, -40, 44, 14, '#090c10', 1.2, '#334155', 0.45);
    out += h.text(17, -30, '50.00', { size: 9.2, color: '#ef4444', weight: '800', anchor: 'end', family: 'monospace' });
    out += h.text(-19, -30.5, 'Hz', { size: 4.3, color: '#f97316', weight: '700', anchor: 'start', family: 'monospace' });
    // Rotary frequency knob on right + RUN/STOP/MODE keys on left
    out += h.circle(13, -14, 7.6, '#2f3b47', '#64748b', 0.7);
    out += h.circle(13, -14, 5.3, '#1e2730', '#94a3b8', 0.4);
    out += h.line(13, -14, 16.5, -18, '#f8fafc', 1.1);
    out += h.rect(-22, -21, 10, 6.2, '#16a34a', 1);
    out += h.text(-17, -16.5, 'RUN', { size: 3.6, color: '#ffffff', weight: '800' });
    out += h.rect(-10, -21, 10, 6.2, '#dc2626', 1);
    out += h.text(-5, -16.5, 'STP', { size: 3.6, color: '#ffffff', weight: '800' });
    out += h.rect(-22, -12.5, 10, 6.2, '#334155', 1);
    out += h.text(-17, -8, 'MOD', { size: 3.5, color: '#e2e8f0', weight: '700' });
    out += h.rect(-10, -12.5, 10, 6.2, '#334155', 1);
    out += h.text(-5, -8, 'SET', { size: 3.5, color: '#e2e8f0', weight: '700' });
  }

  // Lower cooling vents + power terminal cover (L1/L2/L3 U/V/W)
  out += h.vents(-25, 2, 50, 5, 3, isLight ? '#64748b' : '#0b1218');
  out += h.rect(-27, 19, 54, 11, '#18222c', 1.2, '#3b4a57', 0.5);
  out += h.text(0, 23.4, 'L1  L2  L3  ·  U  V  W', { size: 3.8, color: '#94a3b8', weight: '700', family: 'monospace' });
  out += repeat(6, (i) => h.circle(-20 + i * 8, 27.2, 1.7, '#94a3b8', '#0f172a', 0.4));

  // Status LED
  out += h.statusLed(25, -49.5, 2.2);
  return out;
}

function drawEnergyMeter(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 16);
  const isSiemens = v6.formFactor === 'meter-siemens-pac';

  // Panel-mount 96x96 DIN outer flange + inner recessed bezel
  let out =
    h.rect(-50, -68, 100, 100, 'body', 5, '#111a22', 0.9) +
    h.rect(-46, -64, 92, 92, 'panel', 3.5, '#2b3844', 0.7) +
    // Top brand accent strip
    h.rect(-44, -62, 88, 13, 'accent', 2) +
    h.text(-38, -53.2, brand.toUpperCase(), { size: 7.4, color: '#ffffff', weight: '800', anchor: 'start', letterSpacing: '0.5' }) +
    h.text(38, -53.5, model, { size: 5.0, color: '#e2f1f5', weight: '700', anchor: 'end', family: 'monospace' });

  // Multi-row backlit graphic LCD screen
  const lcdFill = isSiemens ? 'lcd' : '#18362a';
  const lcdInk = isSiemens ? '#0b222c' : '#86efac';
  const lcdSub = isSiemens ? '#1e4252' : '#4ade80';

  out += h.rect(-40, -45, 80, 48, '#0f172a', 2, '#475569', 0.6);
  out += h.rect(-37, -42, 74, 42, lcdFill, 1.2);
  // 3-phase power quality readout lines
  out += h.text(-33, -33.5, 'UL1  230.4 V', { size: 5.8, color: lcdInk, weight: '800', anchor: 'start', family: 'monospace' });
  out += h.text(-33, -24.5, 'IL1   18.2 A', { size: 5.8, color: lcdInk, weight: '800', anchor: 'start', family: 'monospace' });
  out += h.text(-33, -15.5, 'Ptot 12.4 kW', { size: 5.8, color: lcdInk, weight: '800', anchor: 'start', family: 'monospace' });
  out += h.line(-34, -11, 34, -11, lcdSub, 0.55);
  out += h.text(-33, -4, 'kWh 04829.6  PF 0.98', { size: 4.7, color: lcdSub, weight: '700', anchor: 'start', family: 'monospace' });

  // 4 bottom softkeys (F1 - F4)
  const keys = ['F1', 'F2', 'F3', 'F4'];
  for (let i = 0; i < 4; i++) {
    const kx = -36 + i * 19;
    out += h.rect(kx, 8, 15, 11, isSiemens ? '#cbd5e1' : '#26323d', 1.6, '#0f172a', 0.5);
    out += h.text(kx + 7.5, 15.2, keys[i], { size: 5, color: isSiemens ? '#0f172a' : '#e2e8f0', weight: '800' });
  }

  // Bottom CT/VT/COM label + pulse/status LED
  out += h.text(-36, 25, 'CT/VT · ' + (v6.protocols?.[0] || 'MODBUS').replace('_', ' '), { size: 4.1, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' });
  out += h.statusLed(33, 23.5, 2.3);
  return out;
}

function drawServoSystem(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 14);

  // Left: Slim booksize Siemens SINAMICS V90 Servo Drive
  let out =
    h.rect(-66, -72, 56, 105, 'body', 2.5, '#0f172a', 0.8) +
    h.rect(-63, -69, 50, 99, 'panel', 1.8) +
    // Siemens petrol-teal header
    h.rect(-63, -69, 50, 12, 'accent', 1.5) +
    h.text(-38, -60.8, brand.toUpperCase(), { size: 6.5, color: '#ffffff', weight: '800', letterSpacing: '0.5' }) +
    h.rect(-60, -55, 44, 8, '#111a22', 1) +
    h.text(-38, -49.2, model, { size: 4.8, color: '#99f6e4', weight: '700', family: 'monospace' }) +
    // 6-digit green BOP LED + 4 keys
    h.rect(-59, -44, 42, 13, '#081214', 1, '#334155', 0.5) +
    h.text(-38, -34.8, 'r 1500', { size: 7.4, color: '#34d399', weight: '800', family: 'monospace' }) +
    repeat(4, (i) => h.rect(-58 + i * 10.5, -28.5, 8.5, 5.5, '#334155', 0.9)) +
    // CN1 / CN2 I/O & Encoder ports
    h.rect(-59, -19, 17, 24, '#131d26', 1, '#475569', 0.45) +
    h.text(-50.5, -5.5, 'CN1', { size: 4, color: '#94a3b8', weight: '700', family: 'monospace' }) +
    h.rect(-38, -19, 19, 24, '#131d26', 1, '#475569', 0.45) +
    h.text(-28.5, -5.5, 'CN2', { size: 4, color: '#94a3b8', weight: '700', family: 'monospace' }) +
    // Orange power & motor terminal strip
    h.rect(-59, 10, 42, 16, '#c2410c', 1, '#431407', 0.5) +
    repeat(5, (i) => h.circle(-54 + i * 8, 18, 1.8, '#e2e8f0', '#1e293b', 0.4));

  // Power & encoder harness connecting V90 Drive to SIMOTICS Servo Motor
  out +=
    h.path('M-10 18 Q2 18 8 10 T24 4', 'none', '#ea580c', 2.2) +
    h.path('M-10 -8 Q4 -8 12 -14 T24 -16', 'none', '#16a34a', 1.8);

  // Right: SIMOTICS Flange-Mount Servo Motor with rotating rotor/shaft anchor (#part-rotor)
  out +=
    // Motor mounting flange + rear stator body
    h.rect(6, -34, 58, 56, '#1e262e', 3, '#0b1015', 0.8) +
    repeat(7, (i) => h.rect(9, -30 + i * 7.2, 52, 2.5, '#313d49', 0.5)) +
    // Top power & encoder aviation connectors
    h.rect(18, -44, 11, 11, 'metal', 1.2) +
    h.rect(35, -44, 11, 11, 'metal', 1.2) +
    // Front machined silver mounting flange
    h.rect(8, -28, 44, 44, 'metal', 3, '#334155', 0.7) +
    h.circle(13, -23, 2, '#1e293b') + h.circle(47, -23, 2, '#1e293b') +
    h.circle(13, 11, 2, '#1e293b') + h.circle(47, 11, 2, '#1e293b') +
    // Rotating shaft & coupling disc inside #part-rotor
    h.circle(30, -6, 15.5, '#1e293b', '#94a3b8', 0.9) +
    `<g id="part-rotor">` +
      h.circle(30, -6, 12.2, '#475569', '#cbd5e1', 0.7) +
      repeat(4, (i) => {
        const a = (i * Math.PI) / 2;
        return h.line(30 + Math.cos(a) * 4, -6 + Math.sin(a) * 4, 30 + Math.cos(a) * 11, -6 + Math.sin(a) * 11, '#e2e8f0', 2);
      }) +
      h.circle(30, -6, 4.5, '#e2e8f0', '#1e293b', 0.6) +
      h.rect(28.8, -11.5, 2.4, 3.2, '#0f172a') +
    `</g>` +
    h.text(35, 29, 'SERVO MOTOR', { size: 4.5, color: '#cbd5e1', weight: '700', family: 'monospace' }) +
    h.statusLed(-21, -63, 2.1);

  return out;
}

function drawServoDrive(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 14);

  // Left: Slim booksize EtherCAT Servo Drive (dual ECAT RJ45 IN/OUT + 5-digit LED + CN1/CN2 + orange UVW)
  let out =
    // Right-side aluminium heatsink fins on drive
    h.rect(-66, -71, 61, 103, '#2b3540', 2, '#0f172a', 0.7) +
    repeat(16, (i) => h.rect(-12, -68 + i * 6.0, 9, 2.2, 'metal', 0.35)) +
    // Main slim drive chassis
    h.rect(-67, -73, 56, 106, 'body', 2.4, '#0f172a', 0.8) +
    h.rect(-64.5, -70.5, 51, 101, 'panel', 1.6) +
    // Brand accent header
    h.rect(-64.5, -70.5, 51, 12, 'accent', 1.4) +
    h.text(-39, -62.2, brand.toUpperCase(), { size: 6.6, color: '#ffffff', weight: '800', letterSpacing: '0.5' }) +
    // Model badge
    h.rect(-62, -56.5, 46, 8, '#0f172a', 1) +
    h.text(-39, -50.7, model, { size: 4.4, color: '#38bdf8', weight: '700', family: 'monospace' }) +
    // 5-digit red 7-seg LED + 4 setup pushbuttons
    h.rect(-61, -46, 44, 12, '#090c10', 1, '#334155', 0.45) +
    h.text(-39, -37.2, 'rdy 0', { size: 7.2, color: '#ef4444', weight: '800', family: 'monospace' }) +
    repeat(4, (i) => h.circle(-55.5 + i * 11, -30, 2.1, '#334155', '#94a3b8', 0.4)) +
    // Dual EtherCAT IN / OUT RJ45 ports on left + CN1/CN2 encoder ports on right
    h.rect(-61, -24, 21, 25, '#15202b', 1.1, '#38bdf8', 0.45) +
    h.text(-50.5, -18.5, 'ECAT', { size: 3.7, color: '#38bdf8', weight: '800', family: 'monospace' }) +
    h.rj45(-55.2, -16.5) +
    h.rj45(-55.2, -6.5) +
    h.rect(-37, -24, 19, 25, '#15202b', 1.1, '#475569', 0.45) +
    h.rect(-34.5, -21, 14, 8.5, '#080e14', 0.6, '#94a3b8', 0.4) +
    h.text(-27.5, -15.3, 'CN1', { size: 3.6, color: '#cbd5e1', weight: '700', family: 'monospace' }) +
    h.rect(-34.5, -10.5, 14, 8.5, '#080e14', 0.6, '#94a3b8', 0.4) +
    h.text(-27.5, -4.8, 'CN2', { size: 3.6, color: '#cbd5e1', weight: '700', family: 'monospace' }) +
    // High-voltage L1/L2 · U/V/W orange power terminal strip
    h.rect(-61, 5, 44, 22, '#c2410c', 1.1, '#431407', 0.5) +
    h.text(-39, 11.2, 'L1 L2 · U V W', { size: 3.7, color: '#ffedd5', weight: '800', family: 'monospace' }) +
    repeat(5, (i) => h.circle(-55 + i * 8, 20, 1.8, '#e2e8f0', '#1e293b', 0.4));

  // Motor UVW power cable (orange) + CN2 EtherCAT encoder feedback cable (green)
  out +=
    h.path('M-17 18 Q-2 18 6 10 T24 4', 'none', '#ea580c', 2.2) +
    h.path('M-17 -7 Q0 -7 10 -14 T24 -16', 'none', '#16a34a', 1.8);

  // Right: Coupled Flange-Mount AC Servo Motor with rotating rotor/shaft anchor (#part-rotor)
  out +=
    // Finned matte-black servo motor stator body
    h.rect(6, -34, 58, 56, '#1e262e', 3, '#0b1015', 0.8) +
    repeat(7, (i) => h.rect(9, -30 + i * 7.2, 52, 2.5, '#313d49', 0.5)) +
    // Top power & encoder aviation connectors
    h.rect(18, -44, 11, 11, 'metal', 1.2) +
    h.rect(35, -44, 11, 11, 'metal', 1.2) +
    // Machined silver front mounting flange with 4 mounting holes
    h.rect(8, -28, 44, 44, 'metal', 3, '#334155', 0.7) +
    h.circle(13, -23, 2, '#1e293b') + h.circle(47, -23, 2, '#1e293b') +
    h.circle(13, 11, 2, '#1e293b') + h.circle(47, 11, 2, '#1e293b') +
    // Rotating shaft & coupling disc inside #part-rotor
    h.circle(30, -6, 15.5, '#1e293b', '#94a3b8', 0.9) +
    `<g id="part-rotor">` +
      h.circle(30, -6, 12.2, '#475569', '#cbd5e1', 0.7) +
      repeat(4, (i) => {
        const a = (i * Math.PI) / 2;
        return h.line(30 + Math.cos(a) * 4, -6 + Math.sin(a) * 4, 30 + Math.cos(a) * 11, -6 + Math.sin(a) * 11, '#e2e8f0', 2);
      }) +
      h.circle(30, -6, 4.5, '#e2e8f0', '#1e293b', 0.6) +
      h.rect(28.8, -11.5, 2.4, 3.2, '#0f172a') +
    `</g>` +
    h.text(35, 29, 'SERVO MOTOR', { size: 4.5, color: '#cbd5e1', weight: '700', family: 'monospace' }) +
    h.statusLed(-20, -64.5, 2.1);

  return out;
}

function drawHmi(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 17);
  const compact = /8043|4\.3/i.test(spec.modelNumber);
  const bw = compact ? 114 : 132;
  const bh = compact ? 80 : 88;
  const bx = -bw / 2;
  const by = -62;

  // Flush panel-mount industrial touchscreen HMI bezel
  let out =
    // Subtle mounting shadow & outer metallic gasket lip
    h.rect(bx - 3, by - 3, bw + 6, bh + 6, '#141c24', 5.5, '#090e13', 0.8) +
    h.rect(bx, by, bw, bh, 'body', 4.2, '#475569', 0.7) +
    h.rect(bx + 2.5, by + 2.5, bw - 5, bh - 5, 'panel', 3) +
    // Top brand header strip on bezel
    h.rect(bx + 6, by + 5, 42, 7.5, 'accent', 1.4) +
    h.text(bx + 27, by + 10.6, brand.toUpperCase(), { size: 5.5, color: '#ffffff', weight: '800', letterSpacing: '0.4' }) +
    h.text(bx + bw - 8, by + 10.5, model, { size: 4.8, color: '#cbd5e1', weight: '700', anchor: 'end', family: 'monospace' });

  // Active widescreen LCD touchscreen glass
  const sx = bx + 7;
  const sy = by + 15;
  const sw = bw - 14;
  const sh = bh - 27;

  out +=
    h.rect(sx - 1, sy - 1, sw + 2, sh + 2, '#070c12', 2) +
    h.rect(sx, sy, sw, sh, 'glass', 1.5) +
    // Top HMI SCADA status bar
    h.rect(sx, sy, sw, 8.5, '#0f2d45', 1) +
    h.text(sx + 4, sy + 6, 'SCADA RUNTIME', { size: 4.1, color: '#7dd3fc', weight: '700', anchor: 'start', family: 'monospace' }) +
    h.text(sx + sw - 4, sy + 6, 'ONLINE', { size: 3.9, color: '#4ade80', weight: '800', anchor: 'end', family: 'monospace' }) +
    // Mini trend chart widget on left half
    h.rect(sx + 4, sy + 11.5, sw * 0.52, sh - 24, '#091b2a', 1, '#1e4b6e', 0.45) +
    h.path(
      `M${round(sx + 6)} ${round(sy + sh - 18)} L${round(sx + 14)} ${round(sy + 26)} L${round(sx + 23)} ${round(sy + 30)} L${round(sx + 34)} ${round(sy + 19)} L${round(sx + 45)} ${round(sy + 23)} L${round(sx + sw * 0.52)} ${round(sy + 16)}`,
      'none',
      '#38bdf8',
      1.25
    ) +
    // Bar gauges on right half
    h.rect(sx + sw * 0.59, sy + 11.5, sw * 0.37, sh - 24, '#091b2a', 1, '#1e4b6e', 0.45) +
    repeat(4, (i) => {
      const barH = [18, 25, 14, 21][i];
      const bx2 = sx + sw * 0.63 + i * ((sw * 0.31) / 4);
      const col = ['#38bdf8', '#22c55e', '#f59e0b', '#38bdf8'][i];
      return h.rect(bx2, sy + sh - 14 - barH, 4.8, barH, col, 0.5);
    }) +
    // Bottom touch navigation softkeys inside screen
    repeat(4, (i) => {
      const kw = (sw - 14) / 4;
      return h.rect(sx + 4 + i * (kw + 2), sy + sh - 9.5, kw, 7, '#163b57', 1, '#38bdf8', 0.35);
    });

  // Bottom bezel status strip + PWR/COM LEDs
  out +=
    h.text(bx + 10, by + bh - 4.2, 'HMI TOUCH · ' + (v6.protocols?.[0] || 'MODBUS').replace('_', ' '), { size: 3.9, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' }) +
    h.circle(bx + bw - 18, by + bh - 6, 1.8, '#38bdf8') +
    h.statusLed(bx + bw - 10, by + bh - 6, 2.0);

  return out;
}

function drawPlc(spec, h) {
  const v6 = spec.metadata.v6;
  const brand = v6.shortBrand || spec.manufacturer;
  const model = clampLabel(v6.shortModel || spec.modelNumber, 17);
  const form = v6.formFactor || 'plc-brick';
  const isLightBody = /^#[cdefr]/i.test(v6.bodyHex || '');

  // DIN Rail visible behind every industrial PLC (except all-in-one panel)
  let out = form === 'plc-allinone' ? '' : h.dinRail(136, -24);

  if (form === 'plc-s7-1500') {
    // Siemens SIMATIC S7-1500 modular rack CPU + front color display + side I/O slice
    out +=
      h.rect(-54, -72, 68, 102, 'body', 2.2, '#0b1117', 0.8) +
      h.rect(-51.5, -69.5, 63, 97, 'panel', 1.4) +
      // Petrol-teal Siemens header
      h.rect(-51.5, -69.5, 63, 12, 'accent', 1.2) +
      h.text(-20, -61.2, 'SIEMENS', { size: 6.6, color: '#ffffff', weight: '800', letterSpacing: '0.6' }) +
      h.text(-20, -51, model, { size: 4.5, color: '#99f6e4', weight: '700', family: 'monospace' }) +
      // Iconic S7-1500 front display + navigation cross
      h.rect(-45, -47, 50, 32, '#0d151d', 1.5, '#475569', 0.5) +
      h.rect(-42, -44, 44, 26, 'glass', 1) +
      h.rect(-42, -44, 44, 6, '#009999', 0.6) +
      h.text(-20, -39.5, 'CPU 1513-PN', { size: 4.0, color: '#ffffff', weight: '800', family: 'monospace' }) +
      h.text(-38, -28.5, 'RUN  OK', { size: 5.0, color: '#4ade80', weight: '800', anchor: 'start', family: 'monospace' }) +
      h.text(-38, -21.5, 'PN-IE 1', { size: 4.2, color: '#7dd3fc', weight: '700', anchor: 'start', family: 'monospace' }) +
      // 4-way navigation buttons + ESC/OK
      h.circle(-20, -4, 7.5, '#1e293b', '#64748b', 0.5) +
      h.circle(-20, -4, 2.5, '#475569') +
      h.rect(-44, -8, 12, 6, '#334155', 1) +
      h.rect(-8, -8, 12, 6, '#334155', 1) +
      // Lower PROFINET RJ45 ports
      h.rj45(-42, 14) + h.rj45(-28, 14) +
      h.ledRow(-12, 16, 4, 4.8, [1, 0, 1, 1]) +
      // Adjacent S7-1500 I/O expansion slice on right
      h.rect(16, -72, 36, 102, '#28323c', 2, '#0b1117', 0.8) +
      h.rect(19, -69, 30, 8, '#009999', 1) +
      h.text(34, -63.3, 'DI/DQ', { size: 4.5, color: '#ffffff', weight: '800' }) +
      h.ledRow(21, -55, 5, 5.2, [1, 1, 0, 1, 1]) +
      h.ledRow(21, -49, 5, 5.2, [1, 0, 1, 1, 0]) +
      h.vents(21, -38, 26, 10, 4.5, '#121920') +
      h.screwStrip(20, 16, 4, 6.8, '#16202a') +
      h.statusLed(4, -63.5, 2.1);
  } else if (form === 'plc-s7-1200') {
    // Iconic Siemens SIMATIC S7-1200 / S7-200 SMART compact DIN-rail chassis
    out +=
      h.rect(-58, -66, 116, 94, 'body', 2.8, '#0c1218', 0.8) +
      h.rect(-55, -63, 110, 88, 'panel', 2) +
      // Top & bottom terminal covers with screw strips
      h.screwStrip(-50, -60, 15, 6.6, '#1f2b36') +
      h.screwStrip(-50, 14, 15, 6.6, '#1f2b36') +
      // Petrol-teal Siemens header band
      h.rect(-53, -49, 106, 12.5, 'accent', 1.2) +
      h.text(-48, -40.5, 'SIEMENS', { size: 6.8, color: '#ffffff', weight: '800', anchor: 'start', letterSpacing: '0.6' }) +
      h.text(48, -40.8, 'SIMATIC', { size: 4.8, color: '#ccf5f5', weight: '700', anchor: 'end', family: 'monospace' }) +
      // Model bar
      h.rect(-51, -34, 102, 10, '#111a22', 1) +
      h.text(0, -27.2, model, { size: 4.9, color: '#e2e8f0', weight: '700', family: 'monospace' }) +
      // Left RUN/STOP, ERROR, MAINT status LEDs + Center DI/DQ LED banks + Right RJ45
      h.rect(-50, -21, 24, 30, '#18232d', 1.2) +
      h.text(-38, -14.5, 'RUN', { size: 3.6, color: '#4ade80', weight: '700', family: 'monospace' }) +
      h.text(-38, -7, 'ERR', { size: 3.6, color: '#94a3b8', weight: '700', family: 'monospace' }) +
      h.text(-38, 0.5, 'MNT', { size: 3.6, color: '#f59e0b', weight: '700', family: 'monospace' }) +
      h.rect(-22, -21, 52, 30, '#18232d', 1.2) +
      h.text(-18, -14.5, 'DI', { size: 3.8, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' }) +
      h.ledRow(-9, -17.2, 8, 4.6, [1, 1, 0, 1, 1, 0, 1, 0]) +
      h.text(-18, -2.5, 'DQ', { size: 3.8, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' }) +
      h.ledRow(-9, -5.2, 8, 4.6, [1, 0, 1, 1, 0, 1, 0, 1]) +
      h.rj45(35, -16) +
      h.text(39.5, -1.5, 'PN/ETH', { size: 3.6, color: '#94a3b8', weight: '700', family: 'monospace' }) +
      h.statusLed(-47, -16, 2.0);
  } else if (form === 'plc-lcd-brick') {
    // Allen-Bradley MicroLogix 1400 matte-black brick with built-in monochrome LCD + 4-way pad
    out +=
      h.rect(-62, -65, 124, 93, 'body', 2.6, '#090d11', 0.8) +
      h.rect(-59, -62, 118, 87, 'panel', 1.8) +
      h.screwStrip(-54, -59, 16, 6.7, '#1a222b') +
      h.screwStrip(-54, 14, 16, 6.7, '#1a222b') +
      // Signature red Allen-Bradley bar
      h.rect(-56, -48, 112, 12, 'accent', 1.2) +
      h.text(-51, -39.8, 'Allen-Bradley', { size: 6.4, color: '#ffffff', weight: '800', anchor: 'start' }) +
      h.text(51, -40, model, { size: 4.8, color: '#fee2e2', weight: '700', anchor: 'end', family: 'monospace' }) +
      // Built-in MicroLogix 1400 LCD screen + cursor keys on right
      h.rect(-52, -33, 56, 26, '#0d141a', 1.4, '#475569', 0.5) +
      h.rect(-49, -30, 50, 20, 'lcd', 0.8) +
      h.text(-46, -22, 'RUN  REMOTE', { size: 4.4, color: '#0f2936', weight: '800', anchor: 'start', family: 'monospace' }) +
      h.text(-46, -14, 'IP 192.168.1', { size: 4.0, color: '#0f2936', weight: '700', anchor: 'start', family: 'monospace' }) +
      // Navigation buttons + I/O LED bank + Ethernet/Serial ports
      h.circle(20, -20, 8.5, '#27323d', '#64748b', 0.5) +
      h.circle(20, -20, 2.8, '#94a3b8') +
      h.rj45(38, -28) +
      h.circle(43, -12, 4.2, '#0b1015', '#64748b', 0.55) +
      h.ledRow(-50, -1, 14, 5.4, [1, 1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, 1, 0]) +
      h.statusLed(49, -42, 2.0);
  } else if (form === 'plc-allinone') {
    // Coolmay EX3S PLC+HMI All-in-One: compact touchscreen + visible bottom green PLC terminals
    out +=
      h.rect(-60, -68, 120, 82, 'body', 4, '#0c1218', 0.85) +
      h.rect(-57, -65, 114, 76, 'panel', 3) +
      h.rect(-53, -62, 106, 11, 'accent', 1.4) +
      h.text(-48, -54.5, brand.toUpperCase(), { size: 6.2, color: '#ffffff', weight: '800', anchor: 'start' }) +
      h.text(48, -54.7, 'PLC+HMI ALL-IN-ONE', { size: 4.0, color: '#dbeafe', weight: '700', anchor: 'end', family: 'monospace' }) +
      h.rect(-51, -48, 102, 52, 'glass', 1.5, '#38bdf8', 0.45) +
      h.text(0, -34, model, { size: 5.0, color: '#7dd3fc', weight: '800', family: 'monospace' }) +
      h.text(0, -22, '24MT · 4AD · TC', { size: 4.8, color: '#4ade80', weight: '700', family: 'monospace' }) +
      h.ledRow(-34, -10, 12, 5.6, [1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1]) +
      // Visible bottom green pluggable PLC terminal blocks
      h.screwStrip(-54, 15, 16, 6.7, '#15803d') +
      h.statusLed(47, -2, 2.1);
  } else if (form === 'plc-rack-oled') {
    // KEYENCE KV-8000 sleek black/silver modular rack PLC with OLED display + red accent
    out +=
      h.rect(-54, -71, 68, 101, 'body', 2.4, '#0a0f14', 0.8) +
      h.rect(-51.5, -68.5, 63, 96, 'panel', 1.6) +
      h.rect(-51.5, -68.5, 63, 12, 'accent', 1.2) +
      h.text(-20, -60.2, 'KEYENCE', { size: 6.8, color: '#ffffff', weight: '800', letterSpacing: '0.6' }) +
      h.text(-20, -50, model, { size: 5.2, color: '#fca5a5', weight: '800', family: 'monospace' }) +
      // High-contrast OLED screen
      h.rect(-45, -45, 50, 24, '#05080c', 1.5, '#64748b', 0.5) +
      h.text(-41, -35, 'KV-8000 RUN', { size: 4.8, color: '#38bdf8', weight: '800', anchor: 'start', family: 'monospace' }) +
      h.text(-41, -26.5, '0.4ms  OK', { size: 4.5, color: '#4ade80', weight: '700', anchor: 'start', family: 'monospace' }) +
      h.rj45(-44, -14) + h.rj45(-30, -14) +
      h.rect(-14, -14, 18, 9, '#1f2937', 1, '#94a3b8', 0.4) +
      h.text(-5, -8, 'SD', { size: 4.2, color: '#e2e8f0', weight: '700' }) +
      h.ledRow(-44, 6, 8, 5.2, [1, 1, 1, 0, 1, 0, 1, 1]) +
      // Side expansion slice
      h.rect(16, -71, 36, 101, '#263039', 2, '#0a0f14', 0.8) +
      h.rect(19, -68, 30, 8, '#475569', 1) +
      h.text(34, -62.5, 'I/O', { size: 4.6, color: '#f8fafc', weight: '800' }) +
      h.ledRow(21, -52, 5, 5.2, [1, 0, 1, 1, 0]) +
      h.screwStrip(20, 16, 4, 6.8, '#1e293b') +
      h.statusLed(5, -62.5, 2.1);
  } else if (form === 'plc-slim') {
    // Slim Vertical Modular DIN-Rail PLC (Delta DVP-28SV/SX2, Panasonic FP0R, FLEXEM FL721, Kinco K205)
    out +=
      h.rect(-46, -70, 56, 100, 'body', 2.4, '#1e293b', 0.8) +
      h.rect(-43.5, -67.5, 51, 95, 'panel', 1.6) +
      h.rect(-43.5, -67.5, 51, 12.5, 'accent', 1.4) +
      h.text(-18, -59, brand.toUpperCase(), { size: 6.4, color: '#ffffff', weight: '800', letterSpacing: '0.5' }) +
      h.rect(-41, -53, 46, 9, isLightBody ? '#1e293b' : '#0f172a', 1) +
      h.text(-18, -46.8, model, { size: 4.4, color: '#e2e8f0', weight: '700', family: 'monospace' }) +
      // Vertical I/O LEDs + RUN/STOP toggle switch + COM mini-DIN
      h.rect(-40, -40, 18, 44, '#15202b', 1.2) +
      repeat(8, (i) => h.rect(-36, -37 + i * 5, 4, 2.4, i % 3 === 1 ? '#334155' : '#22c55e', 0.4)) +
      repeat(8, (i) => h.rect(-29, -37 + i * 5, 4, 2.4, i % 2 === 0 ? '#22c55e' : '#334155', 0.4)) +
      // RUN/STOP switch + COM port
      h.rect(-17, -38, 19, 14, '#1e293b', 1.2, '#475569', 0.4) +
      h.text(-7.5, -32, 'RUN', { size: 3.6, color: '#4ade80', weight: '800' }) +
      h.rect(-11, -29.5, 7, 3.8, '#94a3b8', 0.7) +
      h.circle(-7.5, -13, 5.2, '#0d151d', '#64748b', 0.6) +
      h.screwStrip(-41, 13, 7, 6.5, '#166534') +
      // Companion slim I/O expansion slice on right
      h.rect(12, -70, 34, 100, 'body', 2.2, '#1e293b', 0.8) +
      h.rect(14.5, -67.5, 29, 8.5, 'accent', 1) +
      h.text(29, -61.5, 'EXT', { size: 4.6, color: '#ffffff', weight: '800' }) +
      repeat(8, (i) => h.rect(19, -52 + i * 6.5, 4.5, 2.6, i % 2 === 0 ? '#22c55e' : '#334155', 0.4)) +
      h.screwStrip(16, 13, 4, 6.5, '#166534') +
      h.statusLed(1, -61.5, 2.0);
  } else {
    // Classic Industrial Brick PLC (Mitsubishi FX5U, OMRON CP1L, Delta DVP-EX2/14ES, WECON LX3V, Kinco AK840M/K615S)
    out +=
      h.rect(-62, -65, 124, 93, 'body', 2.6, '#0f172a', 0.8) +
      h.rect(-59, -62, 118, 87, 'panel', 1.8) +
      // Top & bottom pluggable screw terminal blocks
      h.screwStrip(-54, -59, 16, 6.7, isLightBody ? '#1f6a4a' : '#18232d') +
      h.screwStrip(-54, 14, 16, 6.7, isLightBody ? '#1f6a4a' : '#18232d') +
      // Bold brand header bar
      h.rect(-56, -48, 112, 12.5, 'accent', 1.2) +
      h.text(-51, -39.5, brand.toUpperCase(), { size: 6.6, color: '#ffffff', weight: '800', anchor: 'start', letterSpacing: '0.5' }) +
      h.text(51, -39.8, 'PLC', { size: 4.8, color: '#f1f5f9', weight: '800', anchor: 'end', family: 'monospace' }) +
      // Model nameplate strip
      h.rect(-54, -33.5, 108, 10.5, '#111a22', 1) +
      h.text(0, -26.4, model, { size: 5.0, color: '#f8fafc', weight: '700', family: 'monospace' }) +
      // Left status LEDs + Center X/Y I/O LED banks + Right Ethernet/RS-485 port
      h.rect(-54, -20.5, 25, 29.5, '#16202a', 1.2) +
      h.text(-41.5, -13.5, 'PWR', { size: 3.5, color: '#4ade80', weight: '700', family: 'monospace' }) +
      h.text(-41.5, -6, 'RUN', { size: 3.5, color: '#4ade80', weight: '700', family: 'monospace' }) +
      h.text(-41.5, 1.5, 'ERR', { size: 3.5, color: '#94a3b8', weight: '700', family: 'monospace' }) +
      h.rect(-26, -20.5, 56, 29.5, '#16202a', 1.2) +
      h.text(-22, -13.5, 'IN', { size: 3.7, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' }) +
      h.ledRow(-12, -16.2, 8, 4.8, [1, 1, 0, 1, 1, 0, 1, 0]) +
      h.text(-22, -1.5, 'OUT', { size: 3.7, color: '#94a3b8', weight: '700', anchor: 'start', family: 'monospace' }) +
      h.ledRow(-12, -4.2, 8, 4.8, [1, 0, 1, 1, 0, 1, 0, 1]) +
      h.rj45(36, -15.5) +
      h.text(40.5, -1, (v6.protocols?.[0] || 'COM').split('_')[0].slice(0, 6), { size: 3.5, color: '#94a3b8', weight: '700', family: 'monospace' }) +
      h.statusLed(-50, -7, 2.0);
  }

  return out;
}

/**
 * Generate a sanitized-ready 148 x 122 industrial front-elevation SVG for a Control & Automation component.
 *
 * @param {object} spec
 * @returns {string}
 */
export function makeAutomationSymbol(spec) {
  const id = spec.id;
  const w = Number(spec.defaultWidth) || 148;
  const hgt = Number(spec.defaultHeight) || 122;
  const v6 = spec.metadata?.v6 || {};
  const kind = v6.kind || spec.isaRole || 'plc';
  const bodyHex = v6.bodyHex || '#2b3540';
  const accentHex = v6.accentHex || '#009999';
  const panelHex = v6.panelHex || shadeHex(bodyHex, 1.06);

  const defs = buildDefs(id, bodyHex, accentHex, panelHex);
  const helpers = makeHelpers(id);

  let body = '';
  switch (kind) {
    case 'vfd':
      body = drawVfd(spec, helpers);
      break;
    case 'energymeter':
      body = drawEnergyMeter(spec, helpers);
      break;
    case 'servo':
      body = drawServoSystem(spec, helpers);
      break;
    case 'servodrive':
      body = drawServoDrive(spec, helpers);
      break;
    case 'hmi':
      body = drawHmi(spec, helpers);
      break;
    case 'plc':
    default:
      body = drawPlc(spec, helpers);
      break;
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${hgt}" width="${w}" height="${hgt}">` +
      `<defs>${defs}</defs>` +
      `<g transform="scale(${round(w / 148)} ${round(hgt / 122)}) translate(74 82)">` +
        `<g id="part-casing">${body}</g>` +
      `</g>` +
    `</svg>`
  );
}
