// Reusable ISA-101 High-Performance Industrial Trend Canvas Engine (Vanilla ES module).
// Zero external dependencies. Supports:
//   - Single-parameter engineering-unit chart with ISA-18.2 alarm limit bands (HH/H/L/LL)
//   - Synchronized Stacked Lanes (multi-unit zero-overlap ISA-101 layout)
//   - Unit-Grouped Multi-Y Overlay & Normalized 0-100% Overlay
//   - Quality-honest gap breaking + shaded comm-loss intervals (never interpolates across BAD/DISCONNECTED)
//   - Auto-stepped rendering for discrete/boolean signals vs linear for analog signals
//   - Interactive crosshair, Dual-Cursor A/B Delta inspection, drag-to-zoom, and PNG snapshot export.

export const SERIES_PALETTE = Object.freeze([
  '#0284C7', // Deep Sky
  '#059669', // Industrial Emerald
  '#D97706', // Amber
  '#7C3AED', // Violet
  '#E11D48', // Crimson Rose
  '#0D9488', // Teal
  '#EA580C', // Orange
  '#4F46E5', // Indigo
  '#DB2777', // Magenta
  '#65A30D', // Olive Lime
  '#0891B2', // Cyan
  '#9333EA', // Purple
]);

export function formatNum(val, decimals = 3) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  if (Math.abs(n) >= 10000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  if (Math.abs(n) >= 100) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return Number(n.toFixed(decimals)).toString();
}

export function formatAxisTime(tsMs, spanMs) {
  if (!Number.isFinite(tsMs)) return '';
  const d = new Date(tsMs);
  if (spanMs >= 48 * 3600_000) {
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  if (spanMs >= 6 * 3600_000) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function formatDuration(ms) {
  const abs = Math.abs(Number(ms || 0));
  if (!Number.isFinite(abs)) return '—';
  if (abs < 1000) return `${Math.round(abs)} ms`;
  if (abs < 60_000) return `${(abs / 1000).toFixed(2)} s`;
  if (abs < 3600_000) {
    const m = Math.floor(abs / 60_000);
    const s = ((abs % 60_000) / 1000).toFixed(1);
    return `${m}m ${s}s`;
  }
  const h = Math.floor(abs / 3600_000);
  const m = Math.floor((abs % 3600_000) / 60_000);
  return `${h}h ${m}m`;
}

function isGapPoint(pt) {
  if (!pt) return true;
  const q = String(pt.quality || '').toUpperCase();
  return q === 'DISCONNECTED' || q === 'BAD' || pt.value === null || !Number.isFinite(Number(pt.value));
}

function readThemePalette() {
  const cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
  const get = (v, fb) => (cs?.getPropertyValue(v) || '').trim() || fb;
  const bg = get('--bg-input', '#f8fafc');
  return {
    bg,
    panelBg: get('--bg-panel', '#ffffff'),
    grid: get('--border-hairline', 'rgba(148,163,184,0.22)'),
    axis: get('--border-strong', 'rgba(100,116,139,0.5)'),
    textMuted: get('--text-muted', '#64748b'),
    textPrimary: get('--text-primary', '#0f172a'),
    alarmCrit: get('--alarm-crit', '#dc2626'),
    alarmWarn: get('--alarm-warn', '#d97706'),
    accent: get('--flow-cyan', '#0284c7'),
    gapFill: 'rgba(220, 38, 38, 0.08)',
    zoomFill: 'rgba(2, 132, 199, 0.14)',
    zoomStroke: 'rgba(2, 132, 199, 0.75)',
  };
}

/**
 * Find the nearest point in a sorted series to targetTsMs (within tolerance).
 *
 * @param {Array<{ tsMs: number, value: number | null, quality: string }>} points
 * @param {number} targetTsMs
 * @param {number} [maxDistMs]
 */
export function findNearestPoint(points, targetTsMs, maxDistMs = Infinity) {
  if (!Array.isArray(points) || points.length === 0 || !Number.isFinite(targetTsMs)) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].tsMs < targetTsMs) lo = mid + 1;
    else hi = mid;
  }
  let best = points[lo];
  let bestDist = Math.abs(best.tsMs - targetTsMs);
  if (lo > 0) {
    const prev = points[lo - 1];
    const prevDist = Math.abs(prev.tsMs - targetTsMs);
    if (prevDist < bestDist) {
      best = prev;
      bestDist = prevDist;
    }
  }
  return bestDist <= maxDistMs ? best : null;
}

function computeBoundsForSeriesList(seriesList, { includeBands = false, manualMin = null, manualMax = null } = {}) {
  let minV = Infinity;
  let maxV = -Infinity;
  let discreteOnly = seriesList.length > 0;

  for (const s of seriesList) {
    if (!s.discrete) discreteOnly = false;
    for (const pt of s.points || []) {
      if (isGapPoint(pt)) continue;
      const v = Number(pt.value);
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (includeBands && Array.isArray(s.alarmBands)) {
      for (const b of s.alarmBands) {
        if (Number.isFinite(Number(b?.value))) {
          const bv = Number(b.value);
          if (bv < minV) minV = bv;
          if (bv > maxV) maxV = bv;
        }
      }
    }
  }

  if (!Number.isFinite(minV) || !Number.isFinite(maxV)) {
    minV = discreteOnly ? 0 : 0;
    maxV = discreteOnly ? 1 : 100;
  } else if (discreteOnly) {
    minV = Math.min(0, minV);
    maxV = Math.max(1, maxV);
  } else if (minV === maxV) {
    const pad = Math.abs(minV) > 1e-6 ? Math.abs(minV) * 0.12 : 1;
    minV -= pad;
    maxV += pad;
  } else {
    const pad = (maxV - minV) * 0.1;
    minV -= pad;
    maxV += pad;
  }

  if (manualMin !== null && Number.isFinite(Number(manualMin))) minV = Number(manualMin);
  if (manualMax !== null && Number.isFinite(Number(manualMax))) maxV = Number(manualMax);
  if (minV >= maxV) maxV = minV + 1;

  return { min: minV, max: maxV, discreteOnly };
}

/**
 * Create an interactive ISA-101 Trend Chart controller attached to a host container.
 *
 * @param {{
 *   canvas: HTMLCanvasElement,
 *   tooltipEl?: HTMLElement | null,
 *   onHover?: ((readout: any) => void) | null,
 *   onCursorsChange?: ((cursors: { a: number | null, b: number | null, values: Record<string, any> }) => void) | null,
 *   onZoomRange?: ((range: { fromMs: number, toMs: number } | null) => void) | null,
 * }} options
 */
export function createTrendChart({
  canvas,
  tooltipEl = null,
  onHover = null,
  onCursorsChange = null,
  onZoomRange = null,
}) {
  let state = {
    mode: 'single', // 'single' | 'stacked' | 'multi-y' | 'normalized'
    chartType: 'line', // 'line' | 'bar' | 'pie' | 'dot'
    series: [],
    alarmMarkers: [],
    range: { fromMs: Date.now() - 3600_000, toMs: Date.now() },
    zoomRange: null, // { fromMs, toMs } | null
    showAlarms: true,
    showAlarmBands: true,
    manualYMin: null,
    manualYMax: null,
    colorsByTag: new Map(),
    hiddenTags: new Set(),
    hoverX: null,
    hoverY: null,
    hoverPieIdx: -1,
    cursorA: null, // epoch ms
    cursorB: null, // epoch ms
    dragStartX: null,
    dragCurrentX: null,
  };

  let geom = null;
  let disposed = false;

  function getVisibleSeries() {
    return (state.series || []).filter((s) => s && !state.hiddenTags.has(s.tag));
  }

  function getActiveTimeWindow() {
    if (state.zoomRange && Number.isFinite(state.zoomRange.fromMs) && Number.isFinite(state.zoomRange.toMs)) {
      return state.zoomRange;
    }
    const fromMs = Number(state.range?.fromMs);
    const toMs = Number(state.range?.toMs);
    if (Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs > fromMs) {
      return { fromMs, toMs };
    }
    const now = Date.now();
    return { fromMs: now - 3600_000, toMs: now };
  }

  function getColorForTag(tag, idx = 0) {
    if (state.colorsByTag.has(tag)) return state.colorsByTag.get(tag);
    return SERIES_PALETTE[idx % SERIES_PALETTE.length];
  }

  function emitCursors() {
    if (typeof onCursorsChange !== 'function') return;
    const vis = getVisibleSeries();
    const span = Math.max(1000, getActiveTimeWindow().toMs - getActiveTimeWindow().fromMs);
    const tol = Math.max(span * 0.08, 10_000);
    const values = {};
    for (const s of vis) {
      const ptA = state.cursorA !== null ? findNearestPoint(s.points, state.cursorA, tol) : null;
      const ptB = state.cursorB !== null ? findNearestPoint(s.points, state.cursorB, tol) : null;
      const valA = ptA && !isGapPoint(ptA) ? Number(ptA.value) : null;
      const valB = ptB && !isGapPoint(ptB) ? Number(ptB.value) : null;
      const deltaY = valA !== null && valB !== null ? Number((valB - valA).toFixed(4)) : null;
      const deltaT = state.cursorA !== null && state.cursorB !== null ? (state.cursorB - state.cursorA) : null;
      const ratePerMin = deltaY !== null && deltaT && Math.abs(deltaT) > 0
        ? Number(((deltaY / (deltaT / 60_000))).toFixed(4))
        : null;
      values[s.tag] = { ptA, ptB, valA, valB, deltaY, deltaT, ratePerMin, unit: s.unit || '' };
    }
    onCursorsChange({ a: state.cursorA, b: state.cursorB, values });
  }

  function drawDotMarker(ctx, shapeIdx, x, y, radius, color, stale, panelBg) {
    const shape = shapeIdx % 6;
    ctx.save();
    ctx.beginPath();
    if (shape === 0) {
      // Circle
      ctx.arc(x, y, radius, 0, Math.PI * 2);
    } else if (shape === 1) {
      // Square
      ctx.rect(x - radius, y - radius, radius * 2, radius * 2);
    } else if (shape === 2) {
      // Diamond
      ctx.moveTo(x, y - radius * 1.25);
      ctx.lineTo(x + radius * 1.25, y);
      ctx.lineTo(x, y + radius * 1.25);
      ctx.lineTo(x - radius * 1.25, y);
      ctx.closePath();
    } else if (shape === 3) {
      // Up triangle
      ctx.moveTo(x, y - radius * 1.25);
      ctx.lineTo(x + radius * 1.15, y + radius);
      ctx.lineTo(x - radius * 1.15, y + radius);
      ctx.closePath();
    } else if (shape === 4) {
      // Down triangle
      ctx.moveTo(x - radius * 1.15, y - radius);
      ctx.lineTo(x + radius * 1.15, y - radius);
      ctx.lineTo(x, y + radius * 1.25);
      ctx.closePath();
    } else {
      // Ring + dot (ISA-101 target glyph)
      ctx.arc(x, y, radius * 1.1, 0, Math.PI * 2);
    }

    if (stale) {
      ctx.fillStyle = panelBg;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    } else if (shape === 5) {
      ctx.fillStyle = panelBg;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.4, radius * 0.45), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = panelBg;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSeriesDotTrace(ctx, s, { toX, toY, plotBottom, plotTop, color, theme, seriesIdx = 0 }) {
    const pts = Array.isArray(s.points) ? s.points : [];
    if (pts.length === 0) return;

    // 1. Shade BAD / DISCONNECTED gap intervals & draw SCADA quality-loss X markers at baseline
    let gapStartX = null;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const gap = isGapPoint(pt);
      const px = toX(pt.tsMs);
      if (gap && gapStartX === null) {
        gapStartX = i > 0 ? toX(pts[i - 1].tsMs) : px;
      } else if (!gap && gapStartX !== null) {
        const w = Math.max(2, px - gapStartX);
        ctx.fillStyle = theme.gapFill;
        ctx.fillRect(gapStartX, plotTop, w, plotBottom - plotTop);
        gapStartX = null;
      }
      if (gap) {
        ctx.save();
        ctx.strokeStyle = theme.alarmCrit;
        ctx.lineWidth = 1.2;
        const my = plotBottom - 7;
        ctx.beginPath();
        ctx.moveTo(px - 3, my - 3);
        ctx.lineTo(px + 3, my + 3);
        ctx.moveTo(px + 3, my - 3);
        ctx.lineTo(px - 3, my + 3);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (gapStartX !== null) {
      const lastX = toX(pts[pts.length - 1].tsMs);
      ctx.fillStyle = theme.gapFill;
      ctx.fillRect(gapStartX, plotTop, Math.max(2, lastX - gapStartX), plotBottom - plotTop);
    }

    // 2. Plot exact individual SCADA sample points (ISA-101 honest scatter — zero interpolated lines)
    const validCount = pts.reduce((acc, p) => acc + (isGapPoint(p) ? 0 : 1), 0);
    const baseRadius = validCount > 300 ? 2.5 : (validCount > 100 ? 3.2 : 4.2);

    for (const pt of pts) {
      if (isGapPoint(pt)) continue;
      const px = toX(pt.tsMs);
      const py = toY(Number(pt.value));
      const stale = String(pt.quality || '').toUpperCase() === 'STALE';
      drawDotMarker(ctx, seriesIdx, px, py, baseRadius, color, stale, theme.panelBg);
    }

    // Highlight nearest dot to hover crosshair
    if (state.hoverX !== null && geom) {
      const hoverTs = geom.xToTs(state.hoverX);
      const tol = Math.max(geom.spanMs * 0.08, 10_000);
      const nearest = findNearestPoint(pts, hoverTs, tol);
      if (nearest && !isGapPoint(nearest)) {
        const nx = toX(nearest.tsMs);
        const ny = toY(Number(nearest.value));
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(nx, ny, baseRadius + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawGroupedBarChart(ctx, visSeries, { plotLeft, plotRight, plotTop, plotBottom, plotW, plotH, fromMs, toMs, spanMs, bounds, toY, theme }) {
    const sCount = visSeries.length;
    if (sCount === 0) return;

    const minBinW = Math.max(18, sCount * 9 + 10);
    const binCount = Math.max(8, Math.min(36, Math.floor(plotW / minBinW)));
    const binMs = spanMs / binCount;
    const binPxW = plotW / binCount;
    const groupPad = Math.max(2, Math.min(6, binPxW * 0.12));
    const innerGroupW = Math.max(4, binPxW - groupPad * 2);
    const barGap = sCount > 1 ? Math.max(1, Math.min(3, innerGroupW * 0.08)) : 0;
    const barW = Math.max(2, (innerGroupW - barGap * (sCount - 1)) / sCount);

    const zeroY = (bounds.min <= 0 && bounds.max >= 0) ? toY(0) : plotBottom;

    // Zero baseline line when range crosses zero
    if (bounds.min < 0 && bounds.max > 0) {
      ctx.save();
      ctx.strokeStyle = theme.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(plotLeft, zeroY);
      ctx.lineTo(plotRight, zeroY);
      ctx.stroke();
      ctx.restore();
    }

    const hoveredBin = state.hoverX !== null && state.hoverX >= plotLeft && state.hoverX <= plotRight
      ? Math.min(binCount - 1, Math.max(0, Math.floor((state.hoverX - plotLeft) / binPxW)))
      : -1;

    if (hoveredBin >= 0) {
      ctx.save();
      ctx.fillStyle = theme.accent;
      ctx.globalAlpha = 0.07;
      ctx.fillRect(plotLeft + hoveredBin * binPxW, plotTop, binPxW, plotH);
      ctx.restore();
    }

    const barBins = [];
    for (let b = 0; b < binCount; b++) {
      barBins.push({
        fromMs: fromMs + b * binMs,
        toMs: fromMs + (b + 1) * binMs,
        seriesStats: [],
      });
    }

    visSeries.forEach((s, sIdx) => {
      const color = getColorForTag(s.tag, sIdx);
      const pts = Array.isArray(s.points) ? s.points : [];
      const buckets = Array.from({ length: binCount }, () => ({ sum: 0, count: 0, min: Infinity, max: -Infinity, gaps: 0 }));

      for (const pt of pts) {
        if (!pt || !Number.isFinite(pt.tsMs)) continue;
        if (pt.tsMs < fromMs || pt.tsMs > toMs) continue;
        const bIdx = Math.min(binCount - 1, Math.max(0, Math.floor((pt.tsMs - fromMs) / binMs)));
        const bucket = buckets[bIdx];
        if (isGapPoint(pt)) {
          bucket.gaps += 1;
        } else {
          const v = Number(pt.value);
          bucket.sum += v;
          bucket.count += 1;
          if (v < bucket.min) bucket.min = v;
          if (v > bucket.max) bucket.max = v;
        }
      }

      for (let b = 0; b < binCount; b++) {
        const bk = buckets[b];
        const binX = plotLeft + b * binPxW;
        const bx = binX + groupPad + sIdx * (barW + barGap);

        if (bk.count === 0) {
          if (bk.gaps > 0) {
            ctx.save();
            ctx.fillStyle = theme.gapFill;
            ctx.fillRect(bx, plotTop, barW, plotH);
            ctx.restore();
          }
          barBins[b].seriesStats.push({ tag: s.tag, color, unit: s.unit || '', avg: null, min: null, max: null, count: 0, gaps: bk.gaps });
          continue;
        }

        const avgVal = bk.sum / bk.count;
        const yVal = Math.max(plotTop, Math.min(plotBottom, toY(avgVal)));
        const rectTop = Math.min(zeroY, yVal);
        const rectH = Math.max(2, Math.abs(zeroY - yVal));

        ctx.save();
        ctx.fillStyle = color;
        ctx.globalAlpha = b === hoveredBin ? 0.94 : 0.78;
        ctx.fillRect(bx, rectTop, barW, rectH);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 0.5, rectTop + 0.5, Math.max(1, barW - 1), Math.max(1, rectH - 1));

        // ISA-101 peak-preservation whisker when a time bin aggregates multiple differing samples
        if (bk.count > 1 && bk.max > bk.min) {
          const yMin = Math.max(plotTop, Math.min(plotBottom, toY(bk.min)));
          const yMax = Math.max(plotTop, Math.min(plotBottom, toY(bk.max)));
          const cx = bx + barW / 2;
          ctx.strokeStyle = theme.textPrimary;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx, yMax);
          ctx.lineTo(cx, yMin);
          ctx.moveTo(cx - Math.min(3, barW * 0.35), yMax);
          ctx.lineTo(cx + Math.min(3, barW * 0.35), yMax);
          ctx.moveTo(cx - Math.min(3, barW * 0.35), yMin);
          ctx.lineTo(cx + Math.min(3, barW * 0.35), yMin);
          ctx.stroke();
        }
        ctx.restore();

        barBins[b].seriesStats.push({
          tag: s.tag,
          color,
          unit: s.unit || '',
          avg: avgVal,
          min: bk.min,
          max: bk.max,
          count: bk.count,
          gaps: bk.gaps,
        });
      }
    });

    if (geom) {
      geom.barBins = barBins;
      geom.binPxW = binPxW;
    }
  }

  function buildPieSlices(visSeries) {
    if (visSeries.length >= 2) {
      // Multi-tag proportional comparison for the selected device
      const raw = visSeries.map((s, idx) => {
        const latest = s.liveValue !== null && s.liveValue !== undefined && Number.isFinite(Number(s.liveValue))
          ? Number(s.liveValue)
          : (s.stats?.avg !== null && s.stats?.avg !== undefined && Number.isFinite(Number(s.stats.avg))
            ? Number(s.stats.avg)
            : null);
        return {
          label: s.tag,
          subLabel: s.unit || s.dataType || '',
          color: getColorForTag(s.tag, idx),
          rawValue: latest,
          weight: latest !== null ? Math.abs(latest) : 0,
          unit: s.unit || '',
          quality: s.liveQuality || 'DISCONNECTED',
          mode: 'multi-tag',
        };
      });
      const totalWeight = raw.reduce((acc, r) => acc + r.weight, 0);
      return {
        title: 'PARAMETER SHARE',
        subtitle: `${visSeries.length} tags`,
        totalWeight,
        slices: totalWeight > 0
          ? raw.filter((r) => r.weight > 0).map((r) => ({ ...r, pct: (r.weight / totalWeight) * 100 }))
          : [],
        allRows: raw,
      };
    }

    // Single tag -> ISA-101 Operating State / Band Distribution
    const s = visSeries[0];
    const pts = Array.isArray(s?.points) ? s.points : [];
    const totalPts = pts.length;
    if (totalPts === 0) {
      return { title: s?.tag || 'DISTRIBUTION', subtitle: '0 samples', totalWeight: 0, slices: [], allRows: [] };
    }

    let gapCount = 0;
    const validVals = [];
    for (const pt of pts) {
      if (isGapPoint(pt)) gapCount++;
      else validVals.push(Number(pt.value));
    }

    const slices = [];
    const unit = s.unit ? ` ${s.unit}` : '';

    if (s.discrete) {
      let onCnt = 0;
      let offCnt = 0;
      for (const v of validVals) {
        if (v >= 0.5) onCnt++;
        else offCnt++;
      }
      if (onCnt > 0) slices.push({ label: 'ON (1)', subLabel: `${onCnt} samples`, color: '#059669', rawValue: onCnt, weight: onCnt, unit: 'samples', quality: 'GOOD', mode: 'dist' });
      if (offCnt > 0) slices.push({ label: 'OFF (0)', subLabel: `${offCnt} samples`, color: '#0284C7', rawValue: offCnt, weight: offCnt, unit: 'samples', quality: 'GOOD', mode: 'dist' });
      if (gapCount > 0) slices.push({ label: 'Comm Gap / Bad', subLabel: `${gapCount} samples`, color: '#DC2626', rawValue: gapCount, weight: gapCount, unit: 'samples', quality: 'BAD', mode: 'dist' });
    } else if (Array.isArray(s.alarmBands) && s.alarmBands.length > 0 && validVals.length > 0) {
      const highs = s.alarmBands.filter((b) => b.direction === 'high' && Number.isFinite(Number(b.value))).map((b) => Number(b.value));
      const lows = s.alarmBands.filter((b) => b.direction === 'low' && Number.isFinite(Number(b.value))).map((b) => Number(b.value));
      const hiLim = highs.length ? Math.min(...highs) : Infinity;
      const loLim = lows.length ? Math.max(...lows) : -Infinity;
      let above = 0;
      let normal = 0;
      let below = 0;
      for (const v of validVals) {
        if (v > hiLim) above++;
        else if (v < loLim) below++;
        else normal++;
      }
      if (normal > 0) slices.push({ label: 'Normal Band', subLabel: `${normal} samples`, color: '#059669', rawValue: normal, weight: normal, unit: 'samples', quality: 'GOOD', mode: 'dist' });
      if (above > 0) slices.push({ label: `High (> ${formatNum(hiLim, 2)}${unit})`, subLabel: `${above} samples`, color: '#DC2626', rawValue: above, weight: above, unit: 'samples', quality: 'HIGH', mode: 'dist' });
      if (below > 0) slices.push({ label: `Low (< ${formatNum(loLim, 2)}${unit})`, subLabel: `${below} samples`, color: '#D97706', rawValue: below, weight: below, unit: 'samples', quality: 'LOW', mode: 'dist' });
      if (gapCount > 0) slices.push({ label: 'Comm Gap / Bad', subLabel: `${gapCount} samples`, color: '#94A3B8', rawValue: gapCount, weight: gapCount, unit: 'samples', quality: 'BAD', mode: 'dist' });
    } else if (validVals.length > 0) {
      let minV = Math.min(...validVals);
      let maxV = Math.max(...validVals);
      if (minV === maxV) {
        slices.push({ label: `Constant (${formatNum(minV, 2)}${unit})`, subLabel: `${validVals.length} samples`, color: SERIES_PALETTE[0], rawValue: validVals.length, weight: validVals.length, unit: 'samples', quality: 'GOOD', mode: 'dist' });
      } else {
        const step = (maxV - minV) / 4;
        const counts = [0, 0, 0, 0];
        for (const v of validVals) {
          const qIdx = Math.min(3, Math.max(0, Math.floor((v - minV) / step)));
          counts[qIdx]++;
        }
        const qColors = ['#0284C7', '#059669', '#D97706', '#E11D48'];
        const qNames = ['Q1 Low', 'Q2 Low-Mid', 'Q3 Mid-High', 'Q4 High'];
        for (let i = 0; i < 4; i++) {
          if (counts[i] <= 0) continue;
          const lo = minV + i * step;
          const hi = i === 3 ? maxV : minV + (i + 1) * step;
          slices.push({
            label: `${qNames[i]} (${formatNum(lo, 1)}–${formatNum(hi, 1)}${unit})`,
            subLabel: `${counts[i]} samples`,
            color: qColors[i],
            rawValue: counts[i],
            weight: counts[i],
            unit: 'samples',
            quality: 'GOOD',
            mode: 'dist',
          });
        }
      }
      if (gapCount > 0) {
        slices.push({ label: 'Comm Gap / Bad', subLabel: `${gapCount} samples`, color: '#94A3B8', rawValue: gapCount, weight: gapCount, unit: 'samples', quality: 'BAD', mode: 'dist' });
      }
    } else if (gapCount > 0) {
      slices.push({ label: 'Disconnected / Bad', subLabel: `${gapCount} samples`, color: '#DC2626', rawValue: gapCount, weight: gapCount, unit: 'samples', quality: 'BAD', mode: 'dist' });
    }

    const totalWeight = slices.reduce((acc, sl) => acc + sl.weight, 0);
    return {
      title: 'BAND DISTRIBUTION',
      subtitle: `${totalPts} samples`,
      totalWeight,
      slices: slices.map((sl) => ({ ...sl, pct: totalWeight > 0 ? (sl.weight / totalWeight) * 100 : 0 })),
      allRows: slices,
    };
  }

  function renderPieChart(ctx, visSeries, { cssW, cssH, theme }) {
    const pieData = buildPieSlices(visSeries);
    const isWide = cssW >= 540;
    const legendW = isWide ? Math.min(280, Math.max(190, Math.floor(cssW * 0.36))) : 0;
    const chartAreaW = cssW - legendW;
    const chartAreaH = isWide ? cssH : Math.max(200, cssH * 0.62);
    const cx = chartAreaW / 2;
    const cy = chartAreaH / 2;
    const outerR = Math.max(48, Math.min(chartAreaW, chartAreaH) * 0.40);
    const innerR = outerR * 0.44;

    const sliceGeoms = [];
    if (pieData.slices.length === 0) {
      // Honest empty ring
      ctx.save();
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = Math.max(12, outerR - innerR);
      ctx.beginPath();
      ctx.arc(cx, cy, (outerR + innerR) / 2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = theme.textMuted;
      ctx.font = '600 12px system-ui, -apple-system, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('No non-zero live or window samples', cx, cy);
      ctx.restore();
      geom = { cssW, cssH, isPie: true, cx, cy, outerR, innerR, sliceGeoms: [], plotLeft: 0, plotRight: cssW, plotTop: 0, plotBottom: cssH, fromMs: 0, toMs: 1, spanMs: 1, toX: () => 0, xToTs: () => 0 };
      return;
    }

    let angle = -Math.PI / 2;
    pieData.slices.forEach((sl, idx) => {
      const sweep = (sl.pct / 100) * Math.PI * 2;
      const startAngle = angle;
      const endAngle = angle + sweep;
      const midAngle = startAngle + sweep / 2;
      const isHovered = idx === state.hoverPieIdx;
      const pop = isHovered ? 7 : 0;
      const ox = cx + Math.cos(midAngle) * pop;
      const oy = cy + Math.sin(midAngle) * pop;

      ctx.save();
      ctx.beginPath();
      ctx.arc(ox, oy, outerR, startAngle, endAngle);
      ctx.arc(ox, oy, innerR, endAngle, startAngle, true);
      ctx.closePath();
      ctx.fillStyle = sl.color;
      ctx.globalAlpha = state.hoverPieIdx >= 0 && !isHovered ? 0.68 : 0.94;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = theme.bg;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Percentage label on slice when >= 6%
      if (sl.pct >= 6) {
        const lblR = (outerR + innerR) / 2;
        const lx = ox + Math.cos(midAngle) * lblR;
        const ly = oy + Math.sin(midAngle) * lblR;
        ctx.fillStyle = '#ffffff';
        ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${sl.pct.toFixed(1)}%`, lx, ly);
      }
      ctx.restore();

      sliceGeoms.push({ ...sl, startAngle, endAngle, midAngle });
      angle = endAngle;
    });

    // Center ISA-101 KPI summary inside donut hole
    ctx.save();
    ctx.fillStyle = theme.textMuted;
    ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(pieData.title, cx, cy - 10);
    ctx.fillStyle = theme.textPrimary;
    ctx.font = '700 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.fillText(pieData.subtitle, cx, cy + 8);
    ctx.restore();

    // Right-side (or bottom) SCADA Legend
    const legendX = isWide ? chartAreaW + 8 : 16;
    const legendY = isWide ? Math.max(20, (cssH - Math.min(cssH - 30, pieData.slices.length * 28 + 24)) / 2) : chartAreaH + 6;
    const legendMaxW = isWide ? legendW - 18 : cssW - 32;
    const maxVisibleRows = Math.max(3, Math.floor((cssH - legendY - 12) / 24));

    ctx.save();
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.fillStyle = theme.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(visSeries.length >= 2 ? 'SELECTED PARAMETERS (SHARE)' : 'OPERATING DISTRIBUTION', legendX, legendY);

    let ry = legendY + 18;
    pieData.slices.slice(0, maxVisibleRows).forEach((sl, idx) => {
      const isHovered = idx === state.hoverPieIdx;
      if (isHovered) {
        ctx.fillStyle = theme.accent;
        ctx.globalAlpha = 0.10;
        ctx.fillRect(legendX - 4, ry - 3, legendMaxW + 8, 22);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = sl.color;
      ctx.fillRect(legendX, ry + 3, 10, 10);

      const valStr = sl.mode === 'multi-tag'
        ? `${formatNum(sl.rawValue, 2)}${sl.unit ? ` ${sl.unit}` : ''} (${sl.pct.toFixed(1)}%)`
        : `${sl.rawValue} (${sl.pct.toFixed(1)}%)`;

      ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.fillStyle = theme.textPrimary;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const valW = ctx.measureText(valStr).width + 8;
      ctx.fillText(valStr, legendX + legendMaxW, ry + 8);

      ctx.font = `${isHovered ? '700' : '500'} 11px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = theme.textPrimary;
      ctx.textAlign = 'left';
      ctx.fillText(sl.label, legendX + 16, ry + 8, Math.max(40, legendMaxW - valW - 18));
      ry += 24;
    });
    ctx.restore();

    geom = {
      cssW,
      cssH,
      isPie: true,
      cx,
      cy,
      outerR,
      innerR,
      sliceGeoms,
      plotLeft: 0,
      plotRight: cssW,
      plotTop: 0,
      plotBottom: cssH,
      fromMs: 0,
      toMs: 1,
      spanMs: 1,
      toX: () => 0,
      xToTs: () => 0,
    };
  }

  function drawSeriesTrace(ctx, s, { toX, toY, plotBottom, plotTop, color, theme, drawArea = false }) {
    const pts = Array.isArray(s.points) ? s.points : [];
    if (pts.length === 0) return;

    // 1. Shade BAD / DISCONNECTED gap intervals cleanly (never hide comm loss)
    let gapStartX = null;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const gap = isGapPoint(pt);
      const px = toX(pt.tsMs);
      if (gap && gapStartX === null) {
        gapStartX = i > 0 ? toX(pts[i - 1].tsMs) : px;
      } else if (!gap && gapStartX !== null) {
        const w = Math.max(2, px - gapStartX);
        ctx.fillStyle = theme.gapFill;
        ctx.fillRect(gapStartX, plotTop, w, plotBottom - plotTop);
        gapStartX = null;
      }
    }
    if (gapStartX !== null) {
      const lastX = toX(pts[pts.length - 1].tsMs);
      ctx.fillStyle = theme.gapFill;
      ctx.fillRect(gapStartX, plotTop, Math.max(2, lastX - gapStartX), plotBottom - plotTop);
    }

    // 2. Draw trace segments (stepped for discrete/boolean, linear for analog, breaking on gaps)
    const stepped = Boolean(s.discrete);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = state.mode === 'single' ? 2 : 1.75;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const segments = [];
    let currentSeg = [];
    for (const pt of pts) {
      if (isGapPoint(pt)) {
        if (currentSeg.length > 0) {
          segments.push(currentSeg);
          currentSeg = [];
        }
        continue;
      }
      currentSeg.push({ x: toX(pt.tsMs), y: toY(Number(pt.value)) });
    }
    if (currentSeg.length > 0) segments.push(currentSeg);

    for (const seg of segments) {
      if (seg.length === 1) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(seg[0].x, seg[0].y, 3, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      if (drawArea) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(seg[0].x, plotBottom);
        ctx.lineTo(seg[0].x, seg[0].y);
        for (let i = 1; i < seg.length; i++) {
          if (stepped) ctx.lineTo(seg[i].x, seg[i - 1].y);
          ctx.lineTo(seg[i].x, seg[i].y);
        }
        ctx.lineTo(seg[seg.length - 1].x, plotBottom);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.09;
        ctx.fill();
        ctx.restore();
      }

      ctx.beginPath();
      ctx.moveTo(seg[0].x, seg[0].y);
      for (let i = 1; i < seg.length; i++) {
        if (stepped) ctx.lineTo(seg[i].x, seg[i - 1].y);
        ctx.lineTo(seg[i].x, seg[i].y);
      }
      ctx.stroke();

      // Plot point dots when sparse for crystal-clear single-sample visibility
      if (seg.length <= 45) {
        ctx.fillStyle = color;
        for (const p of seg) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  function drawAlarmBands(ctx, bands, { plotLeft, plotRight, plotTop, plotBottom, toY, theme }) {
    if (!state.showAlarmBands || !Array.isArray(bands) || bands.length === 0) return;
    ctx.save();
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    for (const band of bands) {
      const val = Number(band?.value);
      if (!Number.isFinite(val)) continue;
      const y = toY(val);
      if (y < plotTop - 2 || y > plotBottom + 2) continue;
      const sev = String(band.severity || 'HIGH').toUpperCase();
      const stroke = (sev === 'CRITICAL' || sev === 'EMERGENCY' || sev === 'HIGH' || sev === 'HH' || sev === 'LL')
        ? theme.alarmCrit
        : theme.alarmWarn;

      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.1;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();
      ctx.setLineDash([]);

      const lbl = `${band.direction === 'low' ? 'L' : band.direction === 'high' ? 'H' : '='} ${formatNum(val, 2)}`;
      const tw = ctx.measureText(lbl).width + 8;
      const bx = Math.max(plotLeft + 2, plotRight - tw - 4);
      const by = Math.max(plotTop + 2, Math.min(plotBottom - 14, y - 7));
      ctx.fillStyle = theme.panelBg;
      ctx.globalAlpha = 0.9;
      ctx.fillRect(bx, by, tw, 14);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, tw, 14);
      ctx.fillStyle = stroke;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(lbl, bx + 4, by + 7);
    }
    ctx.restore();
  }

  function drawAlarmMarkers(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme }) {
    if (!state.showAlarms || !Array.isArray(state.alarmMarkers) || state.alarmMarkers.length === 0) return;
    ctx.save();
    ctx.strokeStyle = theme.alarmCrit;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    for (const mk of state.alarmMarkers) {
      if (!Number.isFinite(Number(mk?.tsMs))) continue;
      const x = toX(Number(mk.tsMs));
      if (x < plotLeft || x > plotRight) continue;
      ctx.beginPath();
      ctx.moveTo(x, plotTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();

      // Top alarm triangle glyph (ISA-18.2 visual cue)
      ctx.setLineDash([]);
      ctx.fillStyle = theme.alarmCrit;
      ctx.beginPath();
      ctx.moveTo(x, plotTop + 7);
      ctx.lineTo(x - 4, plotTop);
      ctx.lineTo(x + 4, plotTop);
      ctx.closePath();
      ctx.fill();
      ctx.setLineDash([2, 3]);
    }
    ctx.restore();
  }

  function drawCursorsAndOverlay(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme }) {
    const drawPin = (tsMs, label, color) => {
      if (tsMs === null || !Number.isFinite(tsMs)) return;
      const x = toX(tsMs);
      if (x < plotLeft || x > plotRight) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 2]);
      ctx.beginPath();
      ctx.moveTo(x, plotTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = color;
      ctx.fillRect(x - 9, plotTop, 18, 14);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, x, plotTop + 7);
      ctx.restore();
    };

    drawPin(state.cursorA, 'A', '#0284C7');
    drawPin(state.cursorB, 'B', '#7C3AED');

    // Drag-to-zoom selection highlight
    if (state.dragStartX !== null && state.dragCurrentX !== null && Math.abs(state.dragCurrentX - state.dragStartX) > 4) {
      const x1 = Math.max(plotLeft, Math.min(state.dragStartX, state.dragCurrentX));
      const x2 = Math.min(plotRight, Math.max(state.dragStartX, state.dragCurrentX));
      ctx.save();
      ctx.fillStyle = theme.zoomFill;
      ctx.fillRect(x1, plotTop, x2 - x1, plotBottom - plotTop);
      ctx.strokeStyle = theme.zoomStroke;
      ctx.lineWidth = 1;
      ctx.strokeRect(x1, plotTop, x2 - x1, plotBottom - plotTop);
      ctx.restore();
    }

    // Live hover crosshair
    if (state.hoverX !== null && state.hoverX >= plotLeft && state.hoverX <= plotRight) {
      ctx.save();
      ctx.strokeStyle = theme.axis;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(state.hoverX, plotTop);
      ctx.lineTo(state.hoverX, plotBottom);
      ctx.stroke();
      ctx.restore();
    }
  }

  function render() {
    if (disposed || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(280, Math.floor(rect.width || canvas.parentElement?.clientWidth || 640));
    const visSeries = getVisibleSeries();

    // Dynamic height for stacked lanes so each lane remains readable (ISA-101)
    let cssH = Math.max(280, Math.floor(rect.height || 360));
    if (state.mode === 'stacked' && visSeries.length > 1) {
      const targetH = Math.min(820, Math.max(320, visSeries.length * 116 + 52));
      if (Math.abs(cssH - targetH) > 4) {
        canvas.style.height = `${targetH}px`;
        cssH = targetH;
      }
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.floor(cssW * dpr) || canvas.height !== Math.floor(cssH * dpr)) {
      canvas.width = Math.floor(cssW * dpr);
      canvas.height = Math.floor(cssH * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const theme = readThemePalette();
    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, cssW, cssH);

    if (visSeries.length === 0) {
      geom = null;
      return;
    }

    const { fromMs, toMs } = getActiveTimeWindow();
    const spanMs = Math.max(1000, toMs - fromMs);

    // Pie Chart Mode (ISA-101 Proportional / Operating-Band Distribution)
    if (state.chartType === 'pie') {
      renderPieChart(ctx, visSeries, { cssW, cssH, theme });
      return;
    }

    // Determine multi-Y right axis padding when needed
    const unitGroups = new Map();
    if (state.mode === 'multi-y') {
      for (const s of visSeries) {
        const key = (s.unit || '').trim() || `__tag_${s.tag}`;
        if (!unitGroups.has(key)) unitGroups.set(key, []);
        unitGroups.get(key).push(s);
      }
    }
    const rightAxisNeeded = state.mode === 'multi-y' && unitGroups.size >= 2;
    const padLeft = 64;
    const padRight = rightAxisNeeded ? 64 : 18;
    const padTop = 18;
    const padBottom = 30;
    const plotLeft = padLeft;
    const plotRight = cssW - padRight;
    const plotTop = padTop;
    const plotBottom = cssH - padBottom;
    const plotW = Math.max(40, plotRight - plotLeft);
    const plotH = Math.max(40, plotBottom - plotTop);

    const toX = (tsMs) => plotLeft + ((tsMs - fromMs) / spanMs) * plotW;
    const xToTs = (px) => fromMs + ((px - plotLeft) / plotW) * spanMs;

    geom = { cssW, cssH, plotLeft, plotRight, plotTop, plotBottom, plotW, plotH, fromMs, toMs, spanMs, toX, xToTs };

    // Shared X-axis vertical grid + time labels
    const xTicks = Math.max(4, Math.min(9, Math.floor(plotW / 115)));
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= xTicks; i++) {
      const frac = i / xTicks;
      const x = plotLeft + frac * plotW;
      const tMs = fromMs + frac * spanMs;
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, plotTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();

      ctx.fillStyle = theme.textMuted;
      ctx.fillText(formatAxisTime(tMs, spanMs), x, plotBottom + 8);
    }

    // Mode A: Stacked Synchronized Lanes (ISA-101 default for Multi-Device / Multi-Parameter)
    if (state.mode === 'stacked' && visSeries.length > 1) {
      const laneGap = 10;
      const laneCount = visSeries.length;
      const laneH = Math.max(48, (plotH - laneGap * (laneCount - 1)) / laneCount);

      visSeries.forEach((s, idx) => {
        const lTop = plotTop + idx * (laneH + laneGap);
        const lBottom = lTop + laneH;
        const color = getColorForTag(s.tag, idx);
        const bounds = computeBoundsForSeriesList([s], { includeBands: state.showAlarmBands });
        const toY = (v) => lBottom - ((v - bounds.min) / (bounds.max - bounds.min)) * laneH;

        // Lane border & subtle header
        ctx.strokeStyle = theme.axis;
        ctx.lineWidth = 1;
        ctx.strokeRect(plotLeft, lTop, plotW, laneH);

        // 3 horizontal grid ticks per lane (min, mid, max)
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let t = 0; t <= 2; t++) {
          const frac = t / 2;
          const y = lBottom - frac * laneH;
          const v = bounds.min + frac * (bounds.max - bounds.min);
          if (t === 1) {
            ctx.strokeStyle = theme.grid;
            ctx.beginPath();
            ctx.moveTo(plotLeft, y);
            ctx.lineTo(plotRight, y);
            ctx.stroke();
          }
          ctx.fillStyle = theme.textMuted;
          ctx.fillText(formatNum(v, 2), plotLeft - 6, y);
        }

        // Lane badge (Device / Tag + Unit)
        const laneTitle = `${s.deviceName ? `${s.deviceName} · ` : ''}${s.tag}${s.unit ? ` (${s.unit})` : ''}`;
        ctx.save();
        ctx.font = '600 10px system-ui, -apple-system, sans-serif';
        const tw = Math.min(plotW - 12, ctx.measureText(laneTitle).width + 18);
        ctx.fillStyle = theme.panelBg;
        ctx.globalAlpha = 0.88;
        ctx.fillRect(plotLeft + 4, lTop + 3, tw, 15);
        ctx.globalAlpha = 1;
        ctx.fillStyle = color;
        ctx.fillRect(plotLeft + 7, lTop + 6, 4, 9);
        ctx.fillStyle = theme.textPrimary;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(laneTitle, plotLeft + 15, lTop + 10.5, plotW - 22);
        ctx.restore();

        drawAlarmBands(ctx, s.alarmBands, { plotLeft, plotRight, plotTop: lTop, plotBottom: lBottom, toY, theme });
        drawSeriesTrace(ctx, s, { toX, toY, plotBottom: lBottom, plotTop: lTop, color, theme, drawArea: true });
      });

      drawAlarmMarkers(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme });
      drawCursorsAndOverlay(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme });
      return;
    }

    // Mode B: Single Parameter, Normalized (0-100%), or Unit-Grouped Multi-Y Overlay
    ctx.strokeStyle = theme.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(plotLeft, plotTop, plotW, plotH);

    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const frac = i / yTicks;
      const y = plotBottom - frac * plotH;
      ctx.strokeStyle = theme.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();
    }

    if (state.mode === 'normalized') {
      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= yTicks; i++) {
        const frac = i / yTicks;
        const y = plotBottom - frac * plotH;
        ctx.fillStyle = theme.textMuted;
        ctx.fillText(`${Math.round(frac * 100)}%`, plotLeft - 6, y);
      }

      visSeries.forEach((s, idx) => {
        const color = getColorForTag(s.tag, idx);
        const b = computeBoundsForSeriesList([s], { includeBands: false });
        const toY = (v) => plotBottom - ((v - b.min) / (b.max - b.min)) * plotH;
        drawSeriesTrace(ctx, s, { toX, toY, plotBottom, plotTop, color, theme, drawArea: false });
      });
    } else if (state.mode === 'multi-y' && unitGroups.size >= 2) {
      const groupEntries = [...unitGroups.entries()];
      groupEntries.forEach(([_unitKey, grpSeries], gIdx) => {
        const b = computeBoundsForSeriesList(grpSeries, { includeBands: false });
        const toY = (v) => plotBottom - ((v - b.min) / (b.max - b.min)) * plotH;
        const axisColor = getColorForTag(grpSeries[0].tag, visSeries.indexOf(grpSeries[0]));
        const unitLabel = grpSeries[0].unit || grpSeries[0].tag;

        if (gIdx === 0 || gIdx === 1) {
          const isLeft = gIdx === 0;
          ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
          ctx.textAlign = isLeft ? 'right' : 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = axisColor;
          for (let i = 0; i <= yTicks; i++) {
            const frac = i / yTicks;
            const y = plotBottom - frac * plotH;
            const v = b.min + frac * (b.max - b.min);
            ctx.fillText(formatNum(v, 2), isLeft ? plotLeft - 6 : plotRight + 6, y);
          }
          ctx.font = '600 10px system-ui, -apple-system, sans-serif';
          ctx.textAlign = isLeft ? 'left' : 'right';
          ctx.fillText(unitLabel.slice(0, 14), isLeft ? plotLeft + 4 : plotRight - 4, plotTop - 8);
        }

        for (const s of grpSeries) {
          const sIdx = visSeries.indexOf(s);
          drawSeriesTrace(ctx, s, {
            toX,
            toY,
            plotBottom,
            plotTop,
            color: getColorForTag(s.tag, sIdx),
            theme,
            drawArea: false,
          });
        }
      });
    } else {
      // Single Device (Single or Multi Parameter) OR single-unit overlay
      const isSingleMode = state.mode === 'single' || visSeries.length === 1;
      const includeBands = state.showAlarmBands && isSingleMode;
      const bounds = computeBoundsForSeriesList(visSeries, {
        includeBands,
        manualMin: isSingleMode ? state.manualYMin : null,
        manualMax: isSingleMode ? state.manualYMax : null,
      });
      const toY = (v) => plotBottom - ((v - bounds.min) / (bounds.max - bounds.min)) * plotH;

      ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= yTicks; i++) {
        const frac = i / yTicks;
        const y = plotBottom - frac * plotH;
        const v = bounds.min + frac * (bounds.max - bounds.min);
        ctx.fillStyle = theme.textMuted;
        ctx.fillText(formatNum(v, 2), plotLeft - 6, y);
      }

      const distinctUnits = [...new Set(visSeries.map((s) => (s.unit || '').trim()).filter(Boolean))];
      if (distinctUnits.length > 0) {
        ctx.font = '600 10px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = theme.textMuted;
        ctx.textAlign = 'left';
        ctx.fillText(distinctUnits.slice(0, 3).join(' / '), plotLeft + 4, plotTop - 8);
      }

      if (includeBands) {
        const combinedBands = [];
        for (const s of visSeries) {
          if (Array.isArray(s.alarmBands)) {
            for (const b of s.alarmBands) {
              combinedBands.push(b);
              if (combinedBands.length >= 8) break;
            }
          }
          if (combinedBands.length >= 8) break;
        }
        drawAlarmBands(ctx, combinedBands, { plotLeft, plotRight, plotTop, plotBottom, toY, theme });
      }

      if (state.chartType === 'bar') {
        drawGroupedBarChart(ctx, visSeries, {
          plotLeft,
          plotRight,
          plotTop,
          plotBottom,
          plotW,
          plotH,
          fromMs,
          toMs,
          spanMs,
          bounds,
          toY,
          theme,
        });
      } else if (state.chartType === 'dot') {
        visSeries.forEach((s, idx) => {
          drawSeriesDotTrace(ctx, s, {
            toX,
            toY,
            plotBottom,
            plotTop,
            color: getColorForTag(s.tag, idx),
            theme,
            seriesIdx: idx,
          });
        });
      } else {
        visSeries.forEach((s, idx) => {
          drawSeriesTrace(ctx, s, {
            toX,
            toY,
            plotBottom,
            plotTop,
            color: getColorForTag(s.tag, idx),
            theme,
            drawArea: visSeries.length === 1,
          });
        });
      }
    }

    drawAlarmMarkers(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme });
    drawCursorsAndOverlay(ctx, { plotLeft, plotRight, plotTop, plotBottom, toX, theme });
  }

  function updateHoverReadout(clientX, clientY) {
    if (!geom) return;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // Pie Chart Polar Hit-Testing
    if (geom.isPie) {
      const dx = x - geom.cx;
      const dy = y - geom.cy;
      const dist = Math.hypot(dx, dy);
      let hitIdx = -1;
      if (dist >= geom.innerR * 0.85 && dist <= geom.outerR + 10) {
        let ang = Math.atan2(dy, dx);
        if (ang < -Math.PI / 2) ang += Math.PI * 2;
        for (let i = 0; i < geom.sliceGeoms.length; i++) {
          const sl = geom.sliceGeoms[i];
          if (ang >= sl.startAngle && ang <= sl.endAngle) {
            hitIdx = i;
            break;
          }
        }
      }
      const changed = state.hoverPieIdx !== hitIdx;
      state.hoverPieIdx = hitIdx;
      if (hitIdx >= 0 && tooltipEl) {
        const sl = geom.sliceGeoms[hitIdx];
        const valText = sl.mode === 'multi-tag'
          ? `${formatNum(sl.rawValue, 3)}${sl.unit ? ` ${escapeHtmlLocal(sl.unit)}` : ''}`
          : `${sl.rawValue} sample(s)`;
        tooltipEl.innerHTML = `
          <div style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:700;margin-bottom:3px;">
            <span style="width:9px;height:9px;border-radius:2px;background:${sl.color};flex:none;"></span>
            <span>${escapeHtmlLocal(sl.label)}</span>
          </div>
          <div style="font-size:11px;font-family:ui-monospace,monospace;">Value: <strong>${valText}</strong></div>
          <div style="font-size:11px;font-family:ui-monospace,monospace;">Share: <strong>${sl.pct.toFixed(2)}%</strong> · ${escapeHtmlLocal(sl.quality || '')}</div>
        `;
        tooltipEl.style.display = 'block';
        const tipW = tooltipEl.offsetWidth || 195;
        const tipH = tooltipEl.offsetHeight || 68;
        const leftPos = x + 14 + tipW > geom.cssW ? Math.max(6, x - tipW - 14) : x + 14;
        const topPos = Math.max(6, Math.min(geom.cssH - tipH - 6, y - 16));
        tooltipEl.style.left = `${leftPos}px`;
        tooltipEl.style.top = `${topPos}px`;
      } else if (tooltipEl) {
        tooltipEl.style.display = 'none';
      }
      if (changed) render();
      return;
    }

    if (x < geom.plotLeft || x > geom.plotRight || y < geom.plotTop || y > geom.plotBottom) {
      if (state.hoverX !== null) {
        state.hoverX = null;
        state.hoverY = null;
        if (tooltipEl) tooltipEl.style.display = 'none';
        onHover?.(null);
        render();
      }
      return;
    }

    state.hoverX = x;
    state.hoverY = y;
    const hoverTs = geom.xToTs(x);
    const vis = getVisibleSeries();
    const tol = Math.max(geom.spanMs * 0.08, 10_000);
    const rows = vis.map((s, idx) => {
      const pt = findNearestPoint(s.points, hoverTs, tol);
      return {
        tag: s.tag,
        deviceName: s.deviceName || '',
        unit: s.unit || '',
        color: getColorForTag(s.tag, idx),
        value: pt && !isGapPoint(pt) ? Number(pt.value) : null,
        quality: pt ? String(pt.quality || 'DISCONNECTED') : 'NO DATA',
        tsMs: pt ? pt.tsMs : null,
      };
    });

    if (tooltipEl) {
      if (state.chartType === 'bar' && Array.isArray(geom.barBins) && geom.binPxW > 0) {
        const bIdx = Math.min(geom.barBins.length - 1, Math.max(0, Math.floor((x - geom.plotLeft) / geom.binPxW)));
        const bin = geom.barBins[bIdx];
        const tFrom = new Date(bin.fromMs).toLocaleTimeString([], { hour12: false });
        const tTo = new Date(bin.toMs).toLocaleTimeString([], { hour12: false });
        const bodyHtml = bin.seriesStats.slice(0, 12).map((r) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;line-height:1.45;">
            <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <span style="width:8px;height:8px;border-radius:2px;background:${r.color};flex:none;"></span>
              <span>${escapeHtmlLocal(r.tag)}</span>
            </span>
            <span style="font-family:ui-monospace,monospace;font-weight:700;white-space:nowrap;">
              ${r.avg !== null ? `${formatNum(r.avg, 3)}${r.unit ? ` ${escapeHtmlLocal(r.unit)}` : ''}` : (r.gaps > 0 ? 'GAP' : 'NO DATA')}
            </span>
          </div>
        `).join('');
        tooltipEl.innerHTML = `
          <div style="font-size:10px;font-family:ui-monospace,monospace;color:var(--text-muted);margin-bottom:4px;border-bottom:1px solid var(--border-hairline);padding-bottom:3px;">
            Bin: ${escapeHtmlLocal(tFrom)} – ${escapeHtmlLocal(tTo)}
          </div>
          ${bodyHtml}
        `;
      } else {
        const timeStr = new Date(hoverTs).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
        const dateStr = new Date(hoverTs).toLocaleDateString();
        const bodyHtml = rows.slice(0, 12).map((r) => `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11px;line-height:1.45;">
            <span style="display:inline-flex;align-items:center;gap:5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <span style="width:8px;height:8px;border-radius:2px;background:${r.color};flex:none;"></span>
              <span>${escapeHtmlLocal(r.tag)}</span>
            </span>
            <span style="font-family:ui-monospace,monospace;font-weight:700;white-space:nowrap;">
              ${r.value !== null ? `${formatNum(r.value, 3)}${r.unit ? ` ${escapeHtmlLocal(r.unit)}` : ''}` : escapeHtmlLocal(r.quality)}
            </span>
          </div>
        `).join('');
        tooltipEl.innerHTML = `
          <div style="font-size:10px;font-family:ui-monospace,monospace;color:var(--text-muted);margin-bottom:4px;border-bottom:1px solid var(--border-hairline);padding-bottom:3px;">
            ${escapeHtmlLocal(dateStr)} ${escapeHtmlLocal(timeStr)}
          </div>
          ${bodyHtml}
          ${rows.length > 12 ? `<div style="font-size:10px;color:var(--text-muted);margin-top:3px;">+${rows.length - 12} more pens</div>` : ''}
        `;
      }
      tooltipEl.style.display = 'block';
      const tipW = tooltipEl.offsetWidth || 210;
      const tipH = tooltipEl.offsetHeight || 80;
      const leftPos = x + 14 + tipW > geom.cssW ? Math.max(6, x - tipW - 14) : x + 14;
      const topPos = Math.max(6, Math.min(geom.cssH - tipH - 6, y - 16));
      tooltipEl.style.left = `${leftPos}px`;
      tooltipEl.style.top = `${topPos}px`;
    }

    onHover?.({ tsMs: hoverTs, rows });
    render();
  }

  function escapeHtmlLocal(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function onMouseDown(e) {
    if (e.button !== 0 || !geom || geom.isPie) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < geom.plotLeft || x > geom.plotRight) return;
    state.dragStartX = x;
    state.dragCurrentX = x;
  }

  function onMouseMove(e) {
    if (state.dragStartX !== null && geom && !geom.isPie) {
      const rect = canvas.getBoundingClientRect();
      state.dragCurrentX = Math.max(geom.plotLeft, Math.min(geom.plotRight, e.clientX - rect.left));
    }
    updateHoverReadout(e.clientX, e.clientY);
  }

  function onMouseUp(e) {
    if (state.dragStartX === null || !geom || geom.isPie) return;
    const rect = canvas.getBoundingClientRect();
    const endX = Math.max(geom.plotLeft, Math.min(geom.plotRight, e.clientX - rect.left));
    const deltaPx = Math.abs(endX - state.dragStartX);
    const startX = state.dragStartX;
    state.dragStartX = null;
    state.dragCurrentX = null;

    if (deltaPx >= 14) {
      // Drag-to-Zoom time range
      const t1 = geom.xToTs(Math.min(startX, endX));
      const t2 = geom.xToTs(Math.max(startX, endX));
      if (t2 - t1 >= 1000) {
        state.zoomRange = { fromMs: Math.floor(t1), toMs: Math.ceil(t2) };
        onZoomRange?.(state.zoomRange);
        render();
        return;
      }
    }

    // Single click -> place Cursor A / B for Delta measurement
    const clickedTs = Math.round(geom.xToTs(endX));
    if (state.cursorA === null) {
      state.cursorA = clickedTs;
    } else if (state.cursorB === null) {
      state.cursorB = clickedTs;
    } else {
      state.cursorA = clickedTs;
      state.cursorB = null;
    }
    emitCursors();
    render();
  }

  function onMouseLeave() {
    state.dragStartX = null;
    state.dragCurrentX = null;
    state.hoverX = null;
    state.hoverY = null;
    state.hoverPieIdx = -1;
    if (tooltipEl) tooltipEl.style.display = 'none';
    onHover?.(null);
    render();
  }

  function onDblClick() {
    if (state.zoomRange) {
      state.zoomRange = null;
      onZoomRange?.(null);
      render();
    }
  }

  canvas.addEventListener('mousedown', onMouseDown);
  canvas.addEventListener('mousemove', onMouseMove);
  canvas.addEventListener('mouseup', onMouseUp);
  canvas.addEventListener('mouseleave', onMouseLeave);
  canvas.addEventListener('dblclick', onDblClick);

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function' && canvas.parentElement) {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) render();
    });
    resizeObserver.observe(canvas.parentElement);
  }

  return {
    update(patch = {}) {
      if (patch && patch.chartType && patch.chartType !== state.chartType) {
        state.hoverPieIdx = -1;
        state.hoverX = null;
        state.hoverY = null;
        if (tooltipEl) tooltipEl.style.display = 'none';
      }
      state = { ...state, ...patch };
      render();
      if (state.cursorA !== null || state.cursorB !== null) {
        emitCursors();
      }
    },
    clearCursors() {
      state.cursorA = null;
      state.cursorB = null;
      emitCursors();
      render();
    },
    resetZoom() {
      if (state.zoomRange) {
        state.zoomRange = null;
        onZoomRange?.(null);
        render();
      }
    },
    isZoomed() {
      return Boolean(state.zoomRange);
    },
    exportPngDataUrl() {
      try {
        return canvas.toDataURL('image/png');
      } catch {
        return '';
      }
    },
    render,
    destroy() {
      disposed = true;
      canvas.removeEventListener('mousedown', onMouseDown);
      canvas.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('dblclick', onDblClick);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
    },
  };
}
