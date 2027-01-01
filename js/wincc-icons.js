// MERGE AI SCADA SYSTEM BUILDER — WinCC TIA Portal Industrial SVG Icon Library
// Uniform 16x16 technical line-art engineering glyphs (stroke-width 1.35, crisp square geometry).
// Zero emojis, zero cartoonish clipart — designed for Siemens TIA Portal / WinCC RT Professional chrome.

export const WINCC_ICONS = Object.freeze({
  // === Brand & Workspace ===
  brand:
    '<rect x="1.5" y="1.5" width="13" height="13" stroke="currentColor"/>' +
    '<rect x="3" y="3" width="2.2" height="10" fill="#2d5991" stroke="none"/>' +
    '<polyline points="6.8,12 6.8,4 9.6,8.8 12.4,4 12.4,12" stroke="currentColor"/>' +
    '<rect x="11.3" y="11" width="1.8" height="1.8" fill="#df8220" stroke="none"/>',

  project:
    '<rect x="2" y="1.5" width="12" height="13"/>' +
    '<line x1="2" y1="5" x2="14" y2="5"/>' +
    '<line x1="5.2" y1="5" x2="5.2" y2="14.5"/>' +
    '<line x1="7.2" y1="8" x2="12" y2="8"/>' +
    '<line x1="7.2" y1="10.8" x2="11" y2="10.8"/>',

  'new-project':
    '<path d="M2.5 1.5h7l3 3v4.5"/>' +
    '<path d="M9.5 1.5v3h3"/>' +
    '<path d="M2.5 1.5v13h5.5"/>' +
    '<line x1="11.5" y1="9.5" x2="11.5" y2="14.5" stroke="#2d5991"/>' +
    '<line x1="9" y1="12" x2="14" y2="12" stroke="#2d5991"/>',

  'existing-project':
    '<rect x="2" y="2" width="12" height="4"/>' +
    '<rect x="2" y="6" width="12" height="4"/>' +
    '<rect x="2" y="10" width="12" height="4"/>' +
    '<line x1="6" y1="4" x2="10" y2="4"/>' +
    '<line x1="6" y1="8" x2="10" y2="8"/>' +
    '<line x1="6" y1="12" x2="10" y2="12"/>',

  folder:
    '<path d="M1.5 3.5h4.5l1.5 1.8h7v7.7h-13z"/>' +
    '<line x1="1.5" y1="6.8" x2="14.5" y2="6.8"/>',

  'folder-open':
    '<path d="M1.5 3.2h4.2l1.4 1.6h5.9v2.2"/>' +
    '<path d="M1.5 3.2v9.8h11.3l1.7-6h-11l-2 6"/>',

  // === AI & Agent Engineering ===
  'ai-prompt':
    '<rect x="4" y="4" width="8" height="8"/>' +
    '<polygon points="8,5.8 10.2,8 8,10.2 5.8,8" stroke="#2d5991"/>' +
    '<line x1="6" y1="1.5" x2="6" y2="4"/>' +
    '<line x1="10" y1="1.5" x2="10" y2="4"/>' +
    '<line x1="6" y1="12" x2="6" y2="14.5"/>' +
    '<line x1="10" y1="12" x2="10" y2="14.5"/>' +
    '<line x1="1.5" y1="6" x2="4" y2="6"/>' +
    '<line x1="1.5" y1="10" x2="4" y2="10"/>' +
    '<line x1="12" y1="6" x2="14.5" y2="6"/>' +
    '<line x1="12" y1="10" x2="14.5" y2="10"/>',

  'agent-settings':
    '<circle cx="8" cy="8" r="2.6"/>' +
    '<path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/>' +
    '<circle cx="8" cy="8" r="5" stroke-dasharray="2.4 1.8"/>',

  // === Industrial Devices & Network Topology ===
  devices:
    '<rect x="2" y="2" width="12" height="5"/>' +
    '<rect x="2" y="9" width="12" height="5"/>' +
    '<rect x="3.8" y="3.8" width="1.6" height="1.4" fill="#1f7a3e" stroke="none"/>' +
    '<rect x="3.8" y="10.8" width="1.6" height="1.4" fill="#2d5991" stroke="none"/>' +
    '<line x1="7.5" y1="4.5" x2="12" y2="4.5"/>' +
    '<line x1="7.5" y1="11.5" x2="12" y2="11.5"/>',

  'device-plc':
    '<rect x="2.5" y="1.5" width="11" height="13"/>' +
    '<line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/>' +
    '<line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/>' +
    '<line x1="7.5" y1="4.5" x2="7.5" y2="11.5"/>' +
    '<rect x="4.2" y="6" width="1.6" height="1.6" fill="#1f7a3e" stroke="none"/>' +
    '<rect x="4.2" y="8.6" width="1.6" height="1.6" fill="#df8220" stroke="none"/>' +
    '<line x1="9.5" y1="6.8" x2="11.8" y2="6.8"/>' +
    '<line x1="9.5" y1="9.2" x2="11.8" y2="9.2"/>',

  'device-vfd':
    '<rect x="3" y="1.5" width="10" height="13"/>' +
    '<rect x="5" y="3.3" width="6" height="3.2"/>' +
    '<polyline points="4.8,9.5 6.4,7.8 8.2,10.5 9.8,8.5 11.2,9.5" stroke="#2d5991"/>' +
    '<line x1="5" y1="12.3" x2="11" y2="12.3"/>',

  'device-meter':
    '<rect x="2" y="2" width="12" height="12"/>' +
    '<rect x="4" y="4" width="8" height="4.2"/>' +
    '<line x1="5.5" y1="6.1" x2="10.5" y2="6.1" stroke="#2d5991"/>' +
    '<line x1="4.8" y1="11" x2="4.8" y2="12.2"/>' +
    '<line x1="8" y1="11" x2="8" y2="12.2"/>' +
    '<line x1="11.2" y1="11" x2="11.2" y2="12.2"/>',

  'device-sensor':
    '<circle cx="8" cy="5.5" r="3.6"/>' +
    '<line x1="8" y1="5.5" x2="9.8" y2="3.8" stroke="#2d5991"/>' +
    '<line x1="8" y1="9.1" x2="8" y2="14"/>' +
    '<line x1="5" y1="12" x2="11" y2="12"/>' +
    '<line x1="6" y1="14" x2="10" y2="14"/>',

  network:
    '<rect x="5.5" y="1.8" width="5" height="3.4"/>' +
    '<line x1="8" y1="5.2" x2="8" y2="8.5"/>' +
    '<line x1="2.5" y1="8.5" x2="13.5" y2="8.5"/>' +
    '<line x1="3" y1="8.5" x2="3" y2="11"/>' +
    '<line x1="8" y1="8.5" x2="8" y2="11"/>' +
    '<line x1="13" y1="8.5" x2="13" y2="11"/>' +
    '<rect x="1.5" y="11" width="3" height="3"/>' +
    '<rect x="6.5" y="11" width="3" height="3"/>' +
    '<rect x="11.5" y="11" width="3" height="3"/>',

  topology:
    '<line x1="1.5" y1="3" x2="14.5" y2="3" stroke="#2d5991"/>' +
    '<line x1="4.5" y1="3" x2="4.5" y2="7"/>' +
    '<line x1="11.5" y1="3" x2="11.5" y2="7"/>' +
    '<rect x="2.5" y="7" width="4" height="3"/>' +
    '<rect x="9.5" y="7" width="4" height="3"/>' +
    '<line x1="4.5" y1="10" x2="4.5" y2="13.5"/>' +
    '<line x1="11.5" y1="10" x2="11.5" y2="13.5"/>' +
    '<line x1="4.5" y1="13.5" x2="11.5" y2="13.5"/>',

  rack:
    '<rect x="2" y="1.5" width="12" height="13"/>' +
    '<line x1="5" y1="1.5" x2="5" y2="14.5"/>' +
    '<line x1="8" y1="1.5" x2="8" y2="14.5"/>' +
    '<line x1="11" y1="1.5" x2="11" y2="14.5"/>' +
    '<line x1="2" y1="4.2" x2="14" y2="4.2"/>' +
    '<line x1="2" y1="11.8" x2="14" y2="11.8"/>',

  // === Communications, Tags, Protocols & Catalog ===
  comm:
    '<rect x="1.5" y="3" width="3" height="10"/>' +
    '<rect x="11.5" y="3" width="3" height="10"/>' +
    '<line x1="4.5" y1="5.8" x2="10.8" y2="5.8" stroke="#2d5991"/>' +
    '<polyline points="8.8,4.1 10.8,5.8 8.8,7.5" stroke="#2d5991"/>' +
    '<line x1="11.5" y1="10.2" x2="5.2" y2="10.2"/>' +
    '<polyline points="7.2,8.5 5.2,10.2 7.2,11.9"/>',

  tags:
    '<path d="M2 2.5h6.5l5.5 5.5-5.5 5.5H2z"/>' +
    '<rect x="4.5" y="6.8" width="2.2" height="2.2"/>' +
    '<line x1="8.2" y1="8" x2="11" y2="8"/>',

  'tag-item':
    '<rect x="2" y="5.5" width="4.5" height="5"/>' +
    '<line x1="6.5" y1="8" x2="14" y2="8"/>' +
    '<line x1="10.5" y1="5.5" x2="10.5" y2="10.5"/>' +
    '<line x1="13.5" y1="6.5" x2="13.5" y2="9.5"/>',

  protocol:
    '<rect x="2" y="2" width="12" height="3"/>' +
    '<rect x="2" y="6.5" width="12" height="3"/>' +
    '<rect x="2" y="11" width="12" height="3"/>' +
    '<line x1="5" y1="5" x2="5" y2="6.5"/>' +
    '<line x1="11" y1="9.5" x2="11" y2="11"/>',

  catalog:
    '<rect x="2" y="2" width="5" height="5"/>' +
    '<rect x="9" y="2" width="5" height="5" stroke="#2d5991"/>' +
    '<rect x="2" y="9" width="5" height="5"/>' +
    '<rect x="9" y="9" width="5" height="5"/>',

  'design-library':
    '<polygon points="8,1.6 13.8,4.6 13.8,11.2 8,14.2 2.2,11.2 2.2,4.6"/>' +
    '<polyline points="2.2,4.6 8,7.6 13.8,4.6" stroke="#2d5991"/>' +
    '<line x1="8" y1="7.6" x2="8" y2="14.2" stroke="#2d5991"/>',

  // === SCADA Runtime Features ===
  features:
    '<rect x="1.8" y="1.8" width="5.2" height="5.2"/>' +
    '<rect x="9" y="1.8" width="5.2" height="5.2" stroke="#2d5991"/>' +
    '<rect x="1.8" y="9" width="5.2" height="5.2"/>' +
    '<rect x="9" y="9" width="5.2" height="5.2"/>' +
    '<line x1="11.6" y1="3.4" x2="11.6" y2="5.4" stroke="#2d5991"/>' +
    '<line x1="10.6" y1="4.4" x2="12.6" y2="4.4" stroke="#2d5991"/>',

  'feature-overview':
    '<rect x="1.5" y="2" width="13" height="12"/>' +
    '<line x1="1.5" y1="5" x2="14.5" y2="5"/>' +
    '<line x1="9.5" y1="5" x2="9.5" y2="14"/>' +
    '<line x1="9.5" y1="9.5" x2="14.5" y2="9.5"/>' +
    '<polyline points="3,11.5 5,8.5 6.8,10 8.2,7.2" stroke="#2d5991"/>',

  'feature-alarms':
    '<polygon points="8,2 14.5,13.5 1.5,13.5"/>' +
    '<line x1="8" y1="6.2" x2="8" y2="9.8" stroke="#c42b2b"/>' +
    '<rect x="7.3" y="11" width="1.4" height="1.4" fill="#c42b2b" stroke="none"/>',

  'feature-historian':
    '<ellipse cx="8" cy="3.8" rx="5.5" ry="2"/>' +
    '<path d="M2.5 3.8v8.4c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V3.8"/>' +
    '<path d="M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2"/>',

  'feature-trends':
    '<polyline points="2,2 2,14 14.5,14"/>' +
    '<polyline points="3.5,11 6.2,7.2 8.8,9.4 11.5,4.6 14,6" stroke="#2d5991"/>' +
    '<rect x="10.7" y="3.8" width="1.6" height="1.6" fill="#2d5991" stroke="none"/>',

  'feature-reports':
    '<rect x="2.5" y="1.5" width="11" height="13"/>' +
    '<line x1="5" y1="4.5" x2="11" y2="4.5"/>' +
    '<line x1="5" y1="11.5" x2="5" y2="9"/>' +
    '<line x1="8" y1="11.5" x2="8" y2="7"/>' +
    '<line x1="11" y1="11.5" x2="11" y2="8.2" stroke="#2d5991"/>',

  'feature-event-log':
    '<line x1="3.5" y1="2" x2="3.5" y2="14"/>' +
    '<rect x="2.5" y="3.2" width="2" height="2" fill="currentColor" stroke="none"/>' +
    '<rect x="2.5" y="7" width="2" height="2" fill="#2d5991" stroke="none"/>' +
    '<rect x="2.5" y="10.8" width="2" height="2" fill="currentColor" stroke="none"/>' +
    '<line x1="6.5" y1="4.2" x2="14" y2="4.2"/>' +
    '<line x1="6.5" y1="8" x2="14" y2="8"/>' +
    '<line x1="6.5" y1="11.8" x2="12" y2="11.8"/>',

  'feature-tag-list':
    '<rect x="1.8" y="2" width="12.4" height="12"/>' +
    '<line x1="1.8" y1="5.2" x2="14.2" y2="5.2"/>' +
    '<line x1="1.8" y1="8.2" x2="14.2" y2="8.2"/>' +
    '<line x1="1.8" y1="11.2" x2="14.2" y2="11.2"/>' +
    '<line x1="6" y1="5.2" x2="6" y2="14"/>' +
    '<line x1="10.5" y1="5.2" x2="10.5" y2="14"/>',

  'feature-scheduler':
    '<rect x="2" y="3" width="12" height="11"/>' +
    '<line x1="2" y1="6.2" x2="14" y2="6.2"/>' +
    '<line x1="5" y1="1.5" x2="5" y2="4"/>' +
    '<line x1="11" y1="1.5" x2="11" y2="4"/>' +
    '<polyline points="8,8 8,10.5 10.2,10.5" stroke="#2d5991"/>',

  'feature-recipes':
    '<rect x="2.5" y="1.8" width="11" height="12.4"/>' +
    '<line x1="5" y1="5" x2="11" y2="5"/>' +
    '<line x1="5" y1="8" x2="9.5" y2="8"/>' +
    '<line x1="5" y1="11" x2="8.5" y2="11"/>' +
    '<rect x="10" y="9.8" width="2" height="2" fill="#2d5991" stroke="none"/>',

  'feature-ask-ai':
    '<path d="M2 2.2h12v8.8H6.5L3 13.8V11H2z"/>' +
    '<polyline points="5,5.2 6.8,6.6 5,8" stroke="#2d5991"/>' +
    '<line x1="8.2" y1="8" x2="11.5" y2="8"/>',

  redundancy:
    '<rect x="1.5" y="2" width="4.5" height="9.5"/>' +
    '<rect x="10" y="2" width="4.5" height="9.5"/>' +
    '<rect x="3" y="3.8" width="1.5" height="1.5" fill="#1f7a3e" stroke="none"/>' +
    '<rect x="11.5" y="3.8" width="1.5" height="1.5" fill="#2d5991" stroke="none"/>' +
    '<line x1="6" y1="5.2" x2="10" y2="5.2" stroke="#2d5991"/>' +
    '<line x1="6" y1="8.2" x2="10" y2="8.2" stroke="#1f7a3e"/>' +
    '<line x1="3.75" y1="11.5" x2="3.75" y2="14"/>' +
    '<line x1="12.25" y1="11.5" x2="12.25" y2="14"/>' +
    '<line x1="3.75" y1="14" x2="12.25" y2="14"/>',

  'feature-design':
    '<rect x="1.8" y="1.8" width="12.4" height="12.4"/>' +
    '<line x1="1.8" y1="4.8" x2="14.2" y2="4.8"/>' +
    '<line x1="4.8" y1="1.8" x2="4.8" y2="14.2"/>' +
    '<rect x="7" y="7" width="4.8" height="4.8" stroke="#2d5991"/>',

  'feature-rbac':
    '<path d="M8 1.5L13.5 3.6v4.6c0 3.2-2.2 5.3-5.5 6.3-3.3-1-5.5-3.1-5.5-6.3V3.6z"/>' +
    '<polyline points="5.6,8 7.3,9.8 10.6,6.2" stroke="#1f7a3e"/>',

  'feature-preflight':
    '<rect x="2.5" y="2.5" width="11" height="12"/>' +
    '<rect x="5.5" y="1.2" width="5" height="2.4"/>' +
    '<polyline points="4.8,7.2 6.1,8.5 8.2,6.2" stroke="#1f7a3e"/>' +
    '<line x1="9.6" y1="7.5" x2="11.8" y2="7.5"/>' +
    '<polyline points="4.8,10.8 6.1,12.1 8.2,9.8" stroke="#1f7a3e"/>' +
    '<line x1="9.6" y1="11.1" x2="11.8" y2="11.1"/>',

  'feature-unlock':
    '<rect x="2.5" y="7.2" width="9.5" height="7"/>' +
    '<path d="M5 7.2V5a2.8 2.8 0 0 1 5.4-1"/>' +
    '<line x1="7.2" y1="9.6" x2="7.2" y2="11.8" stroke="#2d5991"/>',

  // === Engineering Actions & Diagnostics ===
  save:
    '<path d="M2 2h9.5L14 4.5V14H2z"/>' +
    '<rect x="4.5" y="2" width="5.5" height="4"/>' +
    '<rect x="4.5" y="9" width="7" height="5"/>',

  download:
    '<line x1="8" y1="2" x2="8" y2="10.5"/>' +
    '<polyline points="4.8,7.5 8,10.8 11.2,7.5"/>' +
    '<path d="M2.5 11.5V14h11v-2.5"/>',

  run:
    '<polygon points="4.2,2.5 13.2,8 4.2,13.5" fill="currentColor" stroke="currentColor"/>',

  stop:
    '<rect x="3.5" y="3.5" width="9" height="9" fill="currentColor" stroke="currentColor"/>',

  'external-link':
    '<polyline points="9.2,2.5 13.5,2.5 13.5,6.8"/>' +
    '<line x1="7.2" y1="8.8" x2="13.2" y2="2.8"/>' +
    '<path d="M12.2 9.2v4.3h-9.7v-9.7h4.3"/>',

  compile:
    '<rect x="2" y="2" width="6.5" height="6.5"/>' +
    '<rect x="7.5" y="7.5" width="6.5" height="6.5"/>' +
    '<polyline points="10.2,3 13.5,3 13.5,6.3" stroke="#2d5991"/>' +
    '<line x1="13.2" y1="3.3" x2="9.8" y2="6.7" stroke="#2d5991"/>',

  online:
    '<path d="M1.8 8h3.7"/>' +
    '<rect x="5.5" y="5.5" width="5" height="5" stroke="#1f7a3e"/>' +
    '<path d="M10.5 8h3.7"/>' +
    '<rect x="7.1" y="7.1" width="1.8" height="1.8" fill="#1f7a3e" stroke="none"/>',

  offline:
    '<path d="M1.8 8h3.2"/>' +
    '<rect x="5" y="5.8" width="2.2" height="4.4"/>' +
    '<rect x="8.8" y="5.8" width="2.2" height="4.4"/>' +
    '<path d="M11 8h3.2"/>' +
    '<line x1="3" y1="13" x2="13" y2="3" stroke="#b8610d"/>',

  refresh:
    '<path d="M13 8a5 5 0 1 1-1.5-3.6"/>' +
    '<polyline points="13.5,2.2 13.5,5.5 10.2,5.5"/>',

  add:
    '<line x1="8" y1="2.5" x2="8" y2="13.5"/>' +
    '<line x1="2.5" y1="8" x2="13.5" y2="8"/>',

  delete:
    '<line x1="2.5" y1="4" x2="13.5" y2="4"/>' +
    '<path d="M5.5 4V2.2h5V4"/>' +
    '<path d="M3.8 4l.8 10h6.8l.8-10"/>' +
    '<line x1="6.5" y1="6.8" x2="6.5" y2="11.5"/>' +
    '<line x1="9.5" y1="6.8" x2="9.5" y2="11.5"/>',

  edit:
    '<path d="M2.5 13.5h3l7.8-7.8-3-3-7.8 7.8z"/>' +
    '<line x1="8.8" y1="4.2" x2="11.8" y2="7.2"/>',

  search:
    '<circle cx="7" cy="7" r="4.5"/>' +
    '<line x1="10.4" y1="10.4" x2="14" y2="14"/>',

  check:
    '<polyline points="2.5,8.4 6.2,12 13.5,4"/>',

  warning:
    '<polygon points="8,2 14.5,13.5 1.5,13.5" stroke="#b8610d"/>' +
    '<line x1="8" y1="6" x2="8" y2="9.8" stroke="#b8610d"/>' +
    '<rect x="7.3" y="11" width="1.4" height="1.4" fill="#b8610d" stroke="none"/>',

  error:
    '<polygon points="5,1.8 11,1.8 14.2,5 14.2,11 11,14.2 5,14.2 1.8,11 1.8,5" stroke="#c42b2b"/>' +
    '<line x1="5.5" y1="5.5" x2="10.5" y2="10.5" stroke="#c42b2b"/>' +
    '<line x1="10.5" y1="5.5" x2="5.5" y2="10.5" stroke="#c42b2b"/>',

  info:
    '<rect x="2" y="2" width="12" height="12"/>' +
    '<rect x="7.3" y="4.3" width="1.4" height="1.4" fill="currentColor" stroke="none"/>' +
    '<line x1="8" y1="7.2" x2="8" y2="11.5"/>',

  diagnostics:
    '<rect x="1.5" y="2.2" width="13" height="9.2"/>' +
    '<polyline points="3,7.2 5.4,7.2 6.8,4.4 8.6,9.8 10.2,6.4 13,6.4" stroke="#2d5991"/>' +
    '<line x1="5.5" y1="13.8" x2="10.5" y2="13.8"/>' +
    '<line x1="8" y1="11.4" x2="8" y2="13.8"/>',

  properties:
    '<rect x="2" y="2" width="12" height="12"/>' +
    '<line x1="6.2" y1="2" x2="6.2" y2="14"/>' +
    '<line x1="2" y1="6" x2="14" y2="6"/>' +
    '<line x1="2" y1="10" x2="14" y2="10"/>',

  lock:
    '<rect x="3" y="7" width="10" height="7"/>' +
    '<path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/>' +
    '<line x1="8" y1="9.5" x2="8" y2="11.8"/>',

  unlock:
    '<rect x="3" y="7" width="10" height="7"/>' +
    '<path d="M5.2 7V5a2.8 2.8 0 0 1 5.3-1.1"/>' +
    '<line x1="8" y1="9.5" x2="8" y2="11.8"/>',

  user:
    '<circle cx="8" cy="5.2" r="2.7"/>' +
    '<path d="M2.8 14v-1.2c0-2.1 2.2-3.3 5.2-3.3s5.2 1.2 5.2 3.3V14"/>',

  logout:
    '<path d="M8.5 2H2.5v12h6"/>' +
    '<line x1="6.5" y1="8" x2="13.8" y2="8"/>' +
    '<polyline points="11,5.2 13.8,8 11,10.8"/>',

  // === Tree, Pane & Window Controls ===
  'chevron-right':
    '<polyline points="5.5,3.5 10.5,8 5.5,12.5"/>',

  'chevron-down':
    '<polyline points="3.5,5.5 8,10.5 12.5,5.5"/>',

  'sidebar-toggle':
    '<rect x="1.5" y="2" width="13" height="12"/>' +
    '<line x1="5.8" y1="2" x2="5.8" y2="14"/>' +
    '<line x1="3.6" y1="5" x2="3.6" y2="11"/>',

  close:
    '<line x1="3.5" y1="3.5" x2="12.5" y2="12.5"/>' +
    '<line x1="12.5" y1="3.5" x2="3.5" y2="12.5"/>',

  expand:
    '<polyline points="9.5,2.5 13.5,2.5 13.5,6.5"/>' +
    '<line x1="13.2" y1="2.8" x2="9.2" y2="6.8"/>' +
    '<polyline points="6.5,13.5 2.5,13.5 2.5,9.5"/>' +
    '<line x1="2.8" y1="13.2" x2="6.8" y2="9.2"/>',

  collapse:
    '<polyline points="10,6 6,6 6,2"/>' +
    '<line x1="6.3" y1="5.7" x2="10.2" y2="1.8"/>' +
    '<polyline points="6,10 10,10 10,14"/>' +
    '<line x1="9.7" y1="10.3" x2="5.8" y2="14.2"/>',
});

/**
 * Render a crisp Siemens TIA Portal / WinCC 16x16 technical line-art SVG icon.
 * @param {string} name Icon key from WINCC_ICONS
 * @param {number} [size=15] Rendered width & height in px
 * @param {string} [extraClass=''] Optional additional CSS class names
 * @returns {string} Inline SVG markup
 */
export function winccIcon(name, size = 15, extraClass = '') {
  const key = typeof name === 'string' ? name.trim() : '';
  const body = WINCC_ICONS[key] || WINCC_ICONS.info;
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Number(size) : 15;
  const safeClass = extraClass
    ? ' ' + String(extraClass).replace(/[^a-zA-Z0-9_\-\s]/g, '').trim()
    : '';
  return (
    `<svg class="tia-icon${safeClass}" width="${px}" height="${px}" viewBox="0 0 16 16" ` +
    'fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="square" ' +
    `stroke-linejoin="miter" aria-hidden="true">${body}</svg>`
  );
}

export function hasWinccIcon(name) {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(WINCC_ICONS, name);
}
