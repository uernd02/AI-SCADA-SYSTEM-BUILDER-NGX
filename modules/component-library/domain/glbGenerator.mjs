// Pure glTF 2.0 Binary (.glb) Industrial CAD Generator for Starter SCADA Components.
// STRICTLY PURE: zero filesystem I/O, zero SQLite access, zero external dependencies.
// Generates lightweight (120–195 KB, <= 8 primitives, <= 10,000 triangles) realistic PBR
// industrial CAD models with exact PART_* animation nodes and PORT_* anchor nodes.

const GLB_MAGIC = 0x46546c67; // "glTF"
const GLB_VERSION = 2;
const GLB_CHUNK_JSON = 0x4e4f534a; // "JSON"
const GLB_CHUNK_BIN = 0x004e4942; // "BIN\0"
const GENERATOR_ID = 'NGX-SCADA-CAD-GLB/2.0';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------------
// 3D Transform & Vector Math Helpers (Pure, Zero Dependencies)
// ---------------------------------------------------------------------------

function makeTransform({ pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1] } = {}) {
  const [rx, ry, rz] = rot;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // Intrinsic Z * Y * X Euler rotation matrix
  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;
  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  const [scx, scy, scz] = scale;
  const [tx, ty, tz] = pos;

  return {
    m: [
      r00 * scx, r01 * scy, r02 * scz, tx,
      r10 * scx, r11 * scy, r12 * scz, ty,
      r20 * scx, r21 * scy, r22 * scz, tz,
    ],
    // Normal matrix (rotation + inverse scale; uniform or positive scale)
    n: [
      r00 / (scx || 1), r01 / (scy || 1), r02 / (scz || 1),
      r10 / (scx || 1), r11 / (scy || 1), r12 / (scz || 1),
      r20 / (scx || 1), r21 / (scy || 1), r22 / (scz || 1),
    ],
    flipWinding: (scx * scy * scz) < 0,
  };
}

function applyPoint(xf, x, y, z) {
  const m = xf.m;
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11],
  ];
}

function applyNormal(xf, nx, ny, nz) {
  const n = xf.n;
  let ox = n[0] * nx + n[1] * ny + n[2] * nz;
  let oy = n[3] * nx + n[4] * ny + n[5] * nz;
  let oz = n[6] * nx + n[7] * ny + n[8] * nz;
  const len = Math.hypot(ox, oy, oz) || 1;
  return [ox / len, oy / len, oz / len];
}

// ---------------------------------------------------------------------------
// Parametric Industrial CAD Mesh Builder
// ---------------------------------------------------------------------------

class MeshBuilder {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.indices = [];
  }

  vertexCount() {
    return this.positions.length / 3;
  }

  pushVertex(x, y, z, nx, ny, nz) {
    const idx = this.positions.length / 3;
    this.positions.push(x, y, z);
    const len = Math.hypot(nx, ny, nz) || 1;
    this.normals.push(nx / len, ny / len, nz / len);
    return idx;
  }

  pushTri(a, b, c, flip = false) {
    if (flip) {
      this.indices.push(a, c, b);
    } else {
      this.indices.push(a, b, c);
    }
  }

  pushQuad(a, b, c, d, flip = false) {
    this.pushTri(a, b, c, flip);
    this.pushTri(a, c, d, flip);
  }

  /**
   * Add a flat-shaded box centered at origin with optional subdivs for shading density.
   */
  addBox(w, h, d, xform = {}, segs = [1, 1, 1]) {
    const xf = makeTransform(xform);
    const hw = w * 0.5;
    const hh = h * 0.5;
    const hd = d * 0.5;
    const [sx, sy, sz] = segs;

    const addFace = (uAxis, vAxis, nAxis, uLen, vLen, nPos, uSeg, vSeg) => {
      const base = this.vertexCount();
      const [nx, ny, nz] = applyNormal(xf, nAxis[0], nAxis[1], nAxis[2]);
      for (let iv = 0; iv <= vSeg; iv++) {
        const fv = iv / vSeg - 0.5;
        for (let iu = 0; iu <= uSeg; iu++) {
          const fu = iu / uSeg - 0.5;
          const lx = uAxis[0] * fu * uLen + vAxis[0] * fv * vLen + nAxis[0] * nPos;
          const ly = uAxis[1] * fu * uLen + vAxis[1] * fv * vLen + nAxis[1] * nPos;
          const lz = uAxis[2] * fu * uLen + vAxis[2] * fv * vLen + nAxis[2] * nPos;
          const [px, py, pz] = applyPoint(xf, lx, ly, lz);
          this.pushVertex(px, py, pz, nx, ny, nz);
        }
      }
      const stride = uSeg + 1;
      for (let iv = 0; iv < vSeg; iv++) {
        for (let iu = 0; iu < uSeg; iu++) {
          const a = base + iv * stride + iu;
          const b = a + 1;
          const c = a + stride + 1;
          const e = a + stride;
          this.pushQuad(a, b, c, e, xf.flipWinding);
        }
      }
    };

    // +Z, -Z, +X, -X, +Y, -Y (CCW outward)
    addFace([1, 0, 0], [0, 1, 0], [0, 0, 1], w, h, hd, sx, sy);
    addFace([-1, 0, 0], [0, 1, 0], [0, 0, -1], w, h, hd, sx, sy);
    addFace([0, 0, -1], [0, 1, 0], [1, 0, 0], d, h, hw, sz, sy);
    addFace([0, 0, 1], [0, 1, 0], [-1, 0, 0], d, h, hw, sz, sy);
    addFace([1, 0, 0], [0, 0, -1], [0, 1, 0], w, d, hh, sx, sz);
    addFace([1, 0, 0], [0, 0, 1], [0, -1, 0], w, d, hh, sx, sz);
    return this;
  }

  /**
   * Add a chamfered/beveled industrial box with crisp bevel chamfers along all 12 edges.
   */
  addBeveledBox(w, h, d, bevel = 0.02, xform = {}) {
    const b = Math.min(bevel, w * 0.25, h * 0.25, d * 0.25);
    if (b <= 0.0005) return this.addBox(w, h, d, xform);

    const xf = makeTransform(xform);
    const hw = w * 0.5;
    const hh = h * 0.5;
    const hd = d * 0.5;
    const iw = hw - b;
    const ih = hh - b;
    const id = hd - b;

    const addQuadFlat = (p0, p1, p2, p3) => {
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      const [nx, ny, nz] = applyNormal(xf, fnx, fny, fnz);
      const pts = [p0, p1, p2, p3].map((p) => applyPoint(xf, p[0], p[1], p[2]));
      const base = this.vertexCount();
      for (const p of pts) this.pushVertex(p[0], p[1], p[2], nx, ny, nz);
      this.pushQuad(base, base + 1, base + 2, base + 3, xf.flipWinding);
    };

    const addTriFlat = (p0, p1, p2) => {
      const e1x = p1[0] - p0[0], e1y = p1[1] - p0[1], e1z = p1[2] - p0[2];
      const e2x = p2[0] - p0[0], e2y = p2[1] - p0[1], e2z = p2[2] - p0[2];
      const fnx = e1y * e2z - e1z * e2y;
      const fny = e1z * e2x - e1x * e2z;
      const fnz = e1x * e2y - e1y * e2x;
      const [nx, ny, nz] = applyNormal(xf, fnx, fny, fnz);
      const pts = [p0, p1, p2].map((p) => applyPoint(xf, p[0], p[1], p[2]));
      const base = this.vertexCount();
      for (const p of pts) this.pushVertex(p[0], p[1], p[2], nx, ny, nz);
      this.pushTri(base, base + 1, base + 2, xf.flipWinding);
    };

    // 6 main inner faces
    addQuadFlat([-iw, -ih, hd], [iw, -ih, hd], [iw, ih, hd], [-iw, ih, hd]); // +Z
    addQuadFlat([iw, -ih, -hd], [-iw, -ih, -hd], [-iw, ih, -hd], [iw, ih, -hd]); // -Z
    addQuadFlat([hw, -ih, id], [hw, -ih, -id], [hw, ih, -id], [hw, ih, id]); // +X
    addQuadFlat([-hw, -ih, -id], [-hw, -ih, id], [-hw, ih, id], [-hw, ih, -id]); // -X
    addQuadFlat([-iw, hh, id], [iw, hh, id], [iw, hh, -id], [-iw, hh, -id]); // +Y
    addQuadFlat([-iw, -hh, -id], [iw, -hh, -id], [iw, -hh, id], [-iw, -hh, id]); // -Y

    // 12 beveled edge strips
    // Top 4 edges
    addQuadFlat([-iw, ih, hd], [iw, ih, hd], [iw, hh, id], [-iw, hh, id]); // +Z/+Y
    addQuadFlat([iw, ih, -hd], [-iw, ih, -hd], [-iw, hh, -id], [iw, hh, -id]); // -Z/+Y
    addQuadFlat([hw, ih, id], [hw, ih, -id], [iw, hh, -id], [iw, hh, id]); // +X/+Y
    addQuadFlat([-hw, ih, -id], [-hw, ih, id], [-iw, hh, id], [-iw, hh, -id]); // -X/+Y
    // Bottom 4 edges
    addQuadFlat([-iw, -hh, id], [iw, -hh, id], [iw, -ih, hd], [-iw, -ih, hd]); // +Z/-Y
    addQuadFlat([iw, -hh, -id], [-iw, -hh, -id], [-iw, -ih, -hd], [iw, -ih, -hd]); // -Z/-Y
    addQuadFlat([iw, -hh, id], [iw, -hh, -id], [hw, -ih, -id], [hw, -ih, id]); // +X/-Y
    addQuadFlat([-iw, -hh, -id], [-iw, -hh, id], [-hw, -ih, id], [-hw, -ih, -id]); // -X/-Y
    // Vertical 4 edges
    addQuadFlat([iw, -ih, hd], [hw, -ih, id], [hw, ih, id], [iw, ih, hd]); // +X/+Z
    addQuadFlat([hw, -ih, -id], [iw, -ih, -hd], [iw, ih, -hd], [hw, ih, -id]); // +X/-Z
    addQuadFlat([-iw, -ih, -hd], [-hw, -ih, -id], [-hw, ih, -id], [-iw, ih, -hd]); // -X/-Z
    addQuadFlat([-hw, -ih, id], [-iw, -ih, hd], [-iw, ih, hd], [-hw, ih, id]); // -X/+Z

    // 8 chamfered corner triangles
    addTriFlat([iw, ih, hd], [hw, ih, id], [iw, hh, id]); // +++
    addTriFlat([hw, ih, -id], [iw, ih, -hd], [iw, hh, -id]); // ++-
    addTriFlat([-iw, ih, -hd], [-hw, ih, -id], [-iw, hh, -id]); // -+-
    addTriFlat([-hw, ih, id], [-iw, ih, hd], [-iw, hh, id]); // -++
    addTriFlat([hw, -ih, id], [iw, -ih, hd], [iw, -hh, id]); // +-+
    addTriFlat([iw, -ih, -hd], [hw, -ih, -id], [iw, -hh, -id]); // +--
    addTriFlat([-hw, -ih, -id], [-iw, -ih, -hd], [-iw, -hh, -id]); // ---
    addTriFlat([-iw, -ih, hd], [-hw, -ih, id], [-iw, -hh, id]); // --+

    return this;
  }

  /**
   * Revolve a 2D profile [[radius, y], ...] around the Y axis (lathe surface).
   * Duplicate consecutive points in profile create sharp machined normal breaks!
   */
  addLathe(profile, radialSegs = 28, xform = {}, arcAngle = TAU) {
    if (!Array.isArray(profile) || profile.length < 2) return this;
    const xf = makeTransform(xform);
    const closed = Math.abs(arcAngle - TAU) < 1e-4;
    const rings = profile.length;

    // Split into smooth segments separated by duplicate points (sharp corners)
    const segNormals = [];
    for (let i = 0; i < rings; i++) {
      const p = profile[i];
      const prev = i > 0 ? profile[i - 1] : null;
      const next = i < rings - 1 ? profile[i + 1] : null;
      const samePrev = prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 1e-6;
      const sameNext = next && Math.hypot(next[0] - p[0], next[1] - p[1]) < 1e-6;

      let dr = 0;
      let dy = 0;
      if (prev && !samePrev && next && !sameNext) {
        const dr1 = p[0] - prev[0], dy1 = p[1] - prev[1];
        const l1 = Math.hypot(dr1, dy1) || 1;
        const dr2 = next[0] - p[0], dy2 = next[1] - p[1];
        const l2 = Math.hypot(dr2, dy2) || 1;
        dr = dr1 / l1 + dr2 / l2;
        dy = dy1 / l1 + dy2 / l2;
      } else if (next && !sameNext) {
        dr = next[0] - p[0];
        dy = next[1] - p[1];
      } else if (prev && !samePrev) {
        dr = p[0] - prev[0];
        dy = p[1] - prev[1];
      } else {
        dr = 0;
        dy = 1;
      }
      // Outward normal for bottom-to-top profile (r increasing -> normal down, y increasing -> normal outward +r)
      let nr = dy;
      let ny = -dr;
      const nl = Math.hypot(nr, ny) || 1;
      segNormals.push([nr / nl, ny / nl]);
    }

    const base = this.vertexCount();
    const cols = radialSegs + 1;
    for (let i = 0; i < rings; i++) {
      const [r, y] = profile[i];
      const [nr, ny] = segNormals[i];
      for (let j = 0; j <= radialSegs; j++) {
        const theta = closed && j === radialSegs ? 0 : (j / radialSegs) * arcAngle;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        // Note: using x = r*cos, z = -r*sin so increasing theta moves CCW when viewed from +Y
        const lx = r * ct;
        const lz = -r * st;
        const lnx = nr * ct;
        const lnz = -nr * st;
        const [px, py, pz] = applyPoint(xf, lx, y, lz);
        const [nx, nny, nz] = applyNormal(xf, lnx, ny, lnz);
        this.pushVertex(px, py, pz, nx, nny, nz);
      }
    }

    for (let i = 0; i < rings - 1; i++) {
      const p0 = profile[i];
      const p1 = profile[i + 1];
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-6) continue;
      for (let j = 0; j < radialSegs; j++) {
        const a = base + i * cols + j;
        const b = a + 1;
        const c = a + cols + 1;
        const d = a + cols;
        if (p0[0] > 1e-6) this.pushTri(a, b, c, xf.flipWinding);
        if (p1[0] > 1e-6) this.pushTri(a, c, d, xf.flipWinding);
      }
    }
    return this;
  }

  /**
   * Add a cylinder (solid or open-ended) centered at origin along Y axis.
   */
  addCylinder(rTop, rBot, height, radialSegs = 24, xform = {}, openEnded = false, heightSegs = 1) {
    const hh = height * 0.5;
    const profile = [];
    if (!openEnded && rBot > 0) {
      profile.push([0, -hh], [rBot, -hh], [rBot, -hh]);
    } else {
      profile.push([rBot, -hh]);
    }
    for (let i = 1; i < heightSegs; i++) {
      const t = i / heightSegs;
      profile.push([rBot + (rTop - rBot) * t, -hh + height * t]);
    }
    if (!openEnded && rTop > 0) {
      profile.push([rTop, hh], [rTop, hh], [0, hh]);
    } else {
      profile.push([rTop, hh]);
    }
    return this.addLathe(profile, radialSegs, xform);
  }

  /**
   * Add a hollow cylindrical ring / collar / pipe wall along Y axis.
   */
  addHollowCylinder(outerR, innerR, height, radialSegs = 24, xform = {}, chamfer = 0) {
    const hh = height * 0.5;
    const c = Math.min(chamfer, (outerR - innerR) * 0.35, height * 0.25);
    const profile = c > 1e-4
      ? [
        [innerR, -hh],
        [outerR - c, -hh],
        [outerR - c, -hh],
        [outerR, -hh + c],
        [outerR, -hh + c],
        [outerR, hh - c],
        [outerR, hh - c],
        [outerR - c, hh],
        [outerR - c, hh],
        [innerR, hh],
        [innerR, hh],
        [innerR, -hh],
      ]
      : [
        [innerR, -hh],
        [outerR, -hh],
        [outerR, -hh],
        [outerR, hh],
        [outerR, hh],
        [innerR, hh],
        [innerR, hh],
        [innerR, -hh],
      ];
    return this.addLathe(profile, radialSegs, xform);
  }

  /**
   * Add a UV sphere (or hemisphere/dome) centered at origin.
   */
  addSphere(radius, widthSegs = 20, heightSegs = 12, xform = {}, phiStart = 0, phiLen = Math.PI) {
    const profile = [];
    for (let i = 0; i <= heightSegs; i++) {
      // Bottom to top so outward lathe normals point out
      const phi = phiStart + phiLen - (i / heightSegs) * phiLen;
      const r = Math.max(0, radius * Math.sin(phi));
      const y = radius * Math.cos(phi);
      profile.push([r, y]);
    }
    return this.addLathe(profile, widthSegs, xform);
  }

  /**
   * Add a torus or partial arc ring in the XZ plane (around Y axis).
   */
  addTorus(majorR, minorR, majorSegs = 28, minorSegs = 14, xform = {}, arcAngle = TAU) {
    const xf = makeTransform(xform);
    const closed = Math.abs(arcAngle - TAU) < 1e-4;
    const base = this.vertexCount();
    const cols = minorSegs + 1;

    for (let i = 0; i <= majorSegs; i++) {
      const u = closed && i === majorSegs ? 0 : (i / majorSegs) * arcAngle;
      const cu = Math.cos(u);
      const su = Math.sin(u);
      for (let j = 0; j <= minorSegs; j++) {
        const v = j === minorSegs ? 0 : (j / minorSegs) * TAU;
        const cv = Math.cos(v);
        const sv = Math.sin(v);
        const r = majorR + minorR * cv;
        const lx = r * cu;
        const ly = minorR * sv;
        const lz = -r * su;
        const lnx = cv * cu;
        const lny = sv;
        const lnz = -cv * su;
        const [px, py, pz] = applyPoint(xf, lx, ly, lz);
        const [nx, ny, nz] = applyNormal(xf, lnx, lny, lnz);
        this.pushVertex(px, py, pz, nx, ny, nz);
      }
    }

    for (let i = 0; i < majorSegs; i++) {
      for (let j = 0; j < minorSegs; j++) {
        const a = base + i * cols + j;
        const b = a + cols;
        const c = b + 1;
        const d = a + 1;
        this.pushQuad(a, b, c, d, xf.flipWinding);
      }
    }
    return this;
  }

  /**
   * Sweep a circular tube along a 3D polyline path with smooth parallel-transport frames.
   */
  addSweptTube(points, radius, radialSegs = 12, xform = {}, capped = true) {
    if (!Array.isArray(points) || points.length < 2) return this;
    const xf = makeTransform(xform);
    const nPts = points.length;

    const tangents = [];
    for (let i = 0; i < nPts; i++) {
      const pPrev = points[Math.max(0, i - 1)];
      const pNext = points[Math.min(nPts - 1, i + 1)];
      const tx = pNext[0] - pPrev[0];
      const ty = pNext[1] - pPrev[1];
      const tz = pNext[2] - pPrev[2];
      const len = Math.hypot(tx, ty, tz) || 1;
      tangents.push([tx / len, ty / len, tz / len]);
    }

    // Initial normal perpendicular to tangent[0]
    const t0 = tangents[0];
    const up = Math.abs(t0[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    let bx = t0[1] * up[2] - t0[2] * up[1];
    let by = t0[2] * up[0] - t0[0] * up[2];
    let bz = t0[0] * up[1] - t0[1] * up[0];
    let bl = Math.hypot(bx, by, bz) || 1;
    bx /= bl; by /= bl; bz /= bl;
    let nx0 = by * t0[2] - bz * t0[1];
    let ny0 = bz * t0[0] - bx * t0[2];
    let nz0 = bx * t0[1] - by * t0[0];

    const frames = [{ n: [nx0, ny0, nz0], b: [bx, by, bz] }];
    for (let i = 1; i < nPts; i++) {
      const t = tangents[i];
      const prevN = frames[i - 1].n;
      // Gram-Schmidt orthogonalization of prevN against new tangent t
      const dot = prevN[0] * t[0] + prevN[1] * t[1] + prevN[2] * t[2];
      let nnx = prevN[0] - dot * t[0];
      let nny = prevN[1] - dot * t[1];
      let nnz = prevN[2] - dot * t[2];
      const nl = Math.hypot(nnx, nny, nnz);
      if (nl < 1e-5) {
        const alt = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
        nnx = t[1] * alt[2] - t[2] * alt[1];
        nny = t[2] * alt[0] - t[0] * alt[2];
        nnz = t[0] * alt[1] - t[1] * alt[0];
      }
      const nl2 = Math.hypot(nnx, nny, nnz) || 1;
      nnx /= nl2; nny /= nl2; nnz /= nl2;
      const nbx = t[1] * nnz - t[2] * nny;
      const nby = t[2] * nnx - t[0] * nnz;
      const nbz = t[0] * nny - t[1] * nnx;
      frames.push({ n: [nnx, nny, nnz], b: [nbx, nby, nbz] });
    }

    const base = this.vertexCount();
    const cols = radialSegs + 1;
    for (let i = 0; i < nPts; i++) {
      const p = points[i];
      const { n, b } = frames[i];
      for (let j = 0; j <= radialSegs; j++) {
        const a = j === radialSegs ? 0 : (j / radialSegs) * TAU;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const lnx = n[0] * ca + b[0] * sa;
        const lny = n[1] * ca + b[1] * sa;
        const lnz = n[2] * ca + b[2] * sa;
        const lx = p[0] + lnx * radius;
        const ly = p[1] + lny * radius;
        const lz = p[2] + lnz * radius;
        const [px, py, pz] = applyPoint(xf, lx, ly, lz);
        const [wnx, wny, wnz] = applyNormal(xf, lnx, lny, lnz);
        this.pushVertex(px, py, pz, wnx, wny, wnz);
      }
    }

    for (let i = 0; i < nPts - 1; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = base + i * cols + j;
        const b = a + 1;
        const c = a + cols + 1;
        const d = a + cols;
        this.pushQuad(a, b, c, d, xf.flipWinding);
      }
    }

    if (capped) {
      // Start & end caps
      const addCap = (ptIdx, flipCap) => {
        const p = points[ptIdx];
        const t = tangents[ptIdx];
        const { n, b } = frames[ptIdx];
        const sign = flipCap ? -1 : 1;
        const [wnx, wny, wnz] = applyNormal(xf, t[0] * sign, t[1] * sign, t[2] * sign);
        const [cx, cy, cz] = applyPoint(xf, p[0], p[1], p[2]);
        const cIdx = this.pushVertex(cx, cy, cz, wnx, wny, wnz);
        const ringStart = this.vertexCount();
        for (let j = 0; j <= radialSegs; j++) {
          const a = j === radialSegs ? 0 : (j / radialSegs) * TAU;
          const ca = Math.cos(a), sa = Math.sin(a);
          const lx = p[0] + (n[0] * ca + b[0] * sa) * radius;
          const ly = p[1] + (n[1] * ca + b[1] * sa) * radius;
          const lz = p[2] + (n[2] * ca + b[2] * sa) * radius;
          const [px, py, pz] = applyPoint(xf, lx, ly, lz);
          this.pushVertex(px, py, pz, wnx, wny, wnz);
        }
        for (let j = 0; j < radialSegs; j++) {
          if (flipCap) {
            this.pushTri(cIdx, ringStart + j + 1, ringStart + j, xf.flipWinding);
          } else {
            this.pushTri(cIdx, ringStart + j, ringStart + j + 1, xf.flipWinding);
          }
        }
      };
      addCap(0, true);
      addCap(nPts - 1, false);
    }

    return this;
  }

  /**
   * Add a smooth 90-degree (or custom angle) industrial pipe elbow in the XY plane.
   */
  addPipeElbow(bendR, pipeR, arcAngle = Math.PI / 2, bendSegs = 14, radialSegs = 16, xform = {}) {
    const pts = [];
    for (let i = 0; i <= bendSegs; i++) {
      const a = (i / bendSegs) * arcAngle;
      pts.push([bendR * Math.cos(a), bendR * Math.sin(a), 0]);
    }
    return this.addSweptTube(pts, pipeR, radialSegs, xform, false);
  }

  /**
   * Add a compact hexagonal bolt prism (6-sided, flat-capped, 26 verts instead of 56) along Y.
   */
  addHexBolt(radius, height, xform = {}) {
    const xf = makeTransform(xform);
    const hh = height * 0.5;
    const sides = 6;
    const ringBot = [];
    const ringTop = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      ringBot.push([Math.cos(a) * radius, -hh, -Math.sin(a) * radius]);
      ringTop.push([Math.cos(a) * radius, hh, -Math.sin(a) * radius]);
    }
    // 6 side quads (flat shaded per hex face = 24 verts? Even lighter: shared smooth-ish or crisp 12-vert hex)
    const base = this.vertexCount();
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * TAU;
      const ca = Math.cos(a), sa = -Math.sin(a);
      const [bx, by, bz] = applyPoint(xf, ringBot[i][0], ringBot[i][1], ringBot[i][2]);
      const [tx, ty, tz] = applyPoint(xf, ringTop[i][0], ringTop[i][1], ringTop[i][2]);
      const [nx, ny, nz] = applyNormal(xf, ca, 0, sa);
      this.pushVertex(bx, by, bz, nx, ny, nz);
      this.pushVertex(tx, ty, tz, nx, ny, nz);
    }
    for (let i = 0; i < sides; i++) {
      const n = (i + 1) % sides;
      const b0 = base + i * 2;
      const t0 = b0 + 1;
      const b1 = base + n * 2;
      const t1 = b1 + 1;
      this.pushQuad(b0, b1, t1, t0, xf.flipWinding);
    }
    // Top & bottom caps
    const [tnx, tny, tnz] = applyNormal(xf, 0, 1, 0);
    const [tcx, tcy, tcz] = applyPoint(xf, 0, hh, 0);
    const topCenter = this.pushVertex(tcx, tcy, tcz, tnx, tny, tnz);
    const topStart = this.vertexCount();
    for (let i = 0; i < sides; i++) {
      const [px, py, pz] = applyPoint(xf, ringTop[i][0], ringTop[i][1], ringTop[i][2]);
      this.pushVertex(px, py, pz, tnx, tny, tnz);
    }
    for (let i = 0; i < sides; i++) {
      this.pushTri(topCenter, topStart + i, topStart + ((i + 1) % sides), xf.flipWinding);
    }
    const [bnx, bny, bnz] = applyNormal(xf, 0, -1, 0);
    const [bcx, bcy, bcz] = applyPoint(xf, 0, -hh, 0);
    const botCenter = this.pushVertex(bcx, bcy, bcz, bnx, bny, bnz);
    const botStart = this.vertexCount();
    for (let i = 0; i < sides; i++) {
      const [px, py, pz] = applyPoint(xf, ringBot[i][0], ringBot[i][1], ringBot[i][2]);
      this.pushVertex(px, py, pz, bnx, bny, bnz);
    }
    for (let i = 0; i < sides; i++) {
      this.pushTri(botCenter, botStart + ((i + 1) % sides), botStart + i, xf.flipWinding);
    }
    return this;
  }

  /**
   * Add a circle of hexagonal industrial bolts around the Y axis.
   */
  addBoltCircle(boltCount, circleR, boltR, boltH, xform = {}) {
    const baseXf = makeTransform(xform);
    for (let i = 0; i < boltCount; i++) {
      const a = (i / boltCount) * TAU;
      const lx = Math.cos(a) * circleR;
      const lz = Math.sin(a) * circleR;
      const sub = new MeshBuilder();
      sub.addHexBolt(boltR, boltH, { pos: [lx, 0, lz] });
      this.mergeTransformed(sub, baseXf);
    }
    return this;
  }

  /**
   * Add an ANSI raised-face bolted pipe flange (axis along Y).
   */
  addFlangeWithBolts(outerR, boreR, thickness, boltCount = 8, xform = {}, radialSegs = 18) {
    const sub = new MeshBuilder();
    const chamfer = Math.min(0.01, thickness * 0.24);
    sub.addHollowCylinder(outerR, boreR, thickness, radialSegs, {}, chamfer);
    // Raised gasket face
    sub.addHollowCylinder(boreR + (outerR - boreR) * 0.45, boreR, thickness * 0.28, Math.max(12, radialSegs - 4), {
      pos: [0, thickness * 0.56, 0],
    });
    const boltCircleR = boreR + (outerR - boreR) * 0.72;
    const boltR = Math.max(0.012, (outerR - boreR) * 0.14);
    sub.addBoltCircle(boltCount, boltCircleR, boltR, thickness * 1.45, {});
    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add a heavy industrial welded steel skid baseplate with corner anchor pads & bolts.
   * Rests strictly on y = 0 (bottom at y = 0, top at y = h).
   */
  addSkidBaseplate(w, d, h = 0.12, xform = {}) {
    const sub = new MeshBuilder();
    // Main beveled deck plate
    sub.addBeveledBox(w, h * 0.42, d, 0.012, { pos: [0, h - h * 0.21, 0] });
    // Two longitudinal I-beam rails
    const railW = w * 0.96;
    const railH = h * 0.58;
    for (const sz of [-1, 1]) {
      sub.addBox(railW, railH, 0.09, { pos: [0, railH * 0.5, sz * (d * 0.41)] });
    }
    // Cross stiffener ribs
    for (let i = -1; i <= 1; i++) {
      sub.addBox(0.06, railH * 0.85, d * 0.76, { pos: [i * (w * 0.34), railH * 0.45, 0] });
    }
    // 4 corner anchor plates + hex anchor bolts
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const ax = sx * (w * 0.44);
        const az = sz * (d * 0.42);
        sub.addBox(0.14, 0.025, 0.14, { pos: [ax, 0.0125, az] });
        sub.addHexBolt(0.022, h + 0.03, { pos: [ax, (h + 0.03) * 0.5, az] });
      }
    }
    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add radial ribbed cooling fins around a cylindrical motor / housing (axis along Y).
   */
  addRadialFins(count, innerR, outerR, thickness, length, xform = {}) {
    const sub = new MeshBuilder();
    const radialSpan = outerR - innerR;
    const midR = innerR + radialSpan * 0.5;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * TAU;
      sub.addBox(radialSpan, length, thickness, {
        pos: [Math.cos(angle) * midR, 0, Math.sin(angle) * midR],
        rot: [0, -angle, 0],
      });
    }
    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add an industrial steel ladder with rungs, standoff brackets, and optional safety cage.
   */
  addLadderWithCage(height, width = 0.36, rungCount = 8, hasCage = true, xform = {}) {
    const sub = new MeshBuilder();
    const railR = 0.018;
    const rungR = 0.012;
    const hw = width * 0.5;

    // Twin vertical rails
    for (const sx of [-1, 1]) {
      sub.addCylinder(railR, railR, height, 8, { pos: [sx * hw, height * 0.5, 0] });
      for (const f of [0.18, 0.54, 0.86]) {
        sub.addCylinder(0.013, 0.013, 0.14, 6, {
          pos: [sx * hw, height * f, -0.07],
          rot: [Math.PI / 2, 0, 0],
        });
      }
    }

    // Horizontal rungs
    for (let i = 0; i < rungCount; i++) {
      const y = (height / (rungCount + 1)) * (i + 1);
      sub.addCylinder(rungR, rungR, width, 6, {
        pos: [0, y, 0],
        rot: [0, 0, Math.PI / 2],
      });
    }

    // Safety cage hoops & vertical straps on upper half
    if (hasCage) {
      const cageStartY = height * 0.44;
      const cageR = width * 0.82;
      const hoopCount = 3;
      for (let i = 0; i < hoopCount; i++) {
        const y = cageStartY + ((height - cageStartY - 0.04) * i) / (hoopCount - 1);
        sub.addTorus(cageR, 0.012, 14, 6, {
          pos: [0, y, cageR * 0.65],
          rot: [0, Math.PI * 0.92, 0],
        }, Math.PI * 1.16);
      }
      for (const a of [-0.85, 0, 0.85]) {
        const bx = Math.sin(a) * cageR;
        const bz = cageR * 0.65 + Math.cos(a) * cageR;
        sub.addBox(0.022, height - cageStartY, 0.01, {
          pos: [bx, (height + cageStartY) * 0.5, bz],
          rot: [0, a, 0],
        });
      }
    }

    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add a corrugated oil-filled transformer cooling radiator bank.
   */
  addRadiatorBank(finCount, finW, finH, finT, spacing, xform = {}) {
    const sub = new MeshBuilder();
    const totalLen = (finCount - 1) * spacing;
    for (const sy of [-1, 1]) {
      sub.addCylinder(0.045, 0.045, totalLen + 0.12, 12, {
        pos: [0, sy * (finH * 0.42), 0],
        rot: [0, 0, Math.PI / 2],
      });
      sub.addCylinder(0.05, 0.05, 0.16, 10, {
        pos: [0, sy * (finH * 0.42), -finW * 0.52],
        rot: [Math.PI / 2, 0, 0],
      });
    }
    for (let i = 0; i < finCount; i++) {
      const x = -totalLen * 0.5 + i * spacing;
      sub.addBox(finT, finH, finW, { pos: [x, 0, 0] });
    }
    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add a curved 6-blade centrifugal impeller (axis along X so rotation.x spins naturally).
   */
  addCurvedImpeller(bladeCount = 6, hubR = 0.09, outerR = 0.30, width = 0.12, xform = {}) {
    const sub = new MeshBuilder();
    sub.addCylinder(hubR * 0.72, hubR, width * 1.35, 16, { rot: [0, 0, -Math.PI / 2] });
    sub.addHexBolt(hubR * 0.42, width * 1.65, { rot: [0, 0, -Math.PI / 2] });
    sub.addCylinder(outerR * 0.96, outerR * 0.96, 0.022, 22, {
      pos: [-width * 0.48, 0, 0],
      rot: [0, 0, -Math.PI / 2],
    });
    sub.addHollowCylinder(outerR * 0.94, hubR * 1.5, 0.018, 20, {
      pos: [width * 0.48, 0, 0],
      rot: [0, 0, -Math.PI / 2],
    });

    const segs = 3;
    for (let b = 0; b < bladeCount; b++) {
      const baseAngle = (b / bladeCount) * TAU;
      for (let s = 0; s < segs; s++) {
        const t0 = s / segs;
        const t1 = (s + 1) / segs;
        const r0 = hubR * 0.9 + (outerR * 0.92 - hubR * 0.9) * t0;
        const r1 = hubR * 0.9 + (outerR * 0.92 - hubR * 0.9) * t1;
        const a0 = baseAngle + t0 * 0.58;
        const a1 = baseAngle + t1 * 0.58;
        const y0 = Math.cos(a0) * r0, z0 = Math.sin(a0) * r0;
        const y1 = Math.cos(a1) * r1, z1 = Math.sin(a1) * r1;
        const midY = (y0 + y1) * 0.5;
        const midZ = (z0 + z1) * 0.5;
        const segLen = Math.hypot(y1 - y0, z1 - z0) + 0.012;
        const segAng = Math.atan2(z1 - z0, y1 - y0);
        sub.addBox(width * 0.86, segLen, 0.022, {
          pos: [0, midY, midZ],
          rot: [-segAng, 0, 0],
        });
      }
    }

    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add a multi-blade pitched industrial fan assembly (axis along Y).
   */
  addAxialFan(bladeCount = 5, hubR = 0.09, tipR = 0.34, pitchRad = 0.42, xform = {}) {
    const sub = new MeshBuilder();
    sub.addCylinder(hubR * 0.82, hubR, 0.11, 16);
    sub.addSphere(hubR * 0.82, 12, 6, { pos: [0, 0.05, 0] }, 0, Math.PI * 0.5);
    const span = tipR - hubR * 0.8;
    const midR = hubR * 0.8 + span * 0.5;
    for (let i = 0; i < bladeCount; i++) {
      const a = (i / bladeCount) * TAU;
      const bladeSub = new MeshBuilder();
      bladeSub.addBox(span, 0.016, 0.105, { rot: [pitchRad, 0, 0] });
      sub.mergeTransformed(
        bladeSub,
        makeTransform({
          pos: [Math.cos(a) * midR, 0, -Math.sin(a) * midR],
          rot: [0, a, 0],
        })
      );
    }
    this.mergeTransformed(sub, makeTransform(xform));
    return this;
  }

  /**
   * Add a glazed multi-shed HV/LV porcelain insulator bushing (axis along Y, bottom at y = 0).
   */
  addPorcelainBushing(height = 0.65, baseR = 0.085, shedCount = 5, xform = {}, radialSegs = 14) {
    const profile = [[0, 0], [baseR * 1.15, 0], [baseR * 1.15, 0.03], [baseR * 0.72, 0.04]];
    const shedZone = height * 0.78;
    const startY = 0.05;
    for (let i = 0; i < shedCount; i++) {
      const t = i / shedCount;
      const y0 = startY + t * shedZone;
      const yMid = y0 + (shedZone / shedCount) * 0.45;
      const y1 = y0 + (shedZone / shedCount) * 0.85;
      const taper = 1 - t * 0.28;
      const coreR = baseR * 0.56 * taper;
      const shedR = baseR * 1.05 * taper;
      profile.push([coreR, y0], [shedR, yMid], [coreR, y1]);
    }
    const topR = baseR * 0.42;
    profile.push(
      [topR, startY + shedZone + 0.03],
      [topR * 1.35, startY + shedZone + 0.04],
      [topR * 1.35, height - 0.04],
      [topR * 0.55, height - 0.03],
      [topR * 0.55, height],
      [0, height]
    );
    return this.addLathe(profile, radialSegs, xform);
  }

  mergeTransformed(other, xf) {
    const base = this.vertexCount();
    const pos = other.positions;
    const norm = other.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const [px, py, pz] = applyPoint(xf, pos[i], pos[i + 1], pos[i + 2]);
      const [nx, ny, nz] = applyNormal(xf, norm[i], norm[i + 1], norm[i + 2]);
      this.pushVertex(px, py, pz, nx, ny, nz);
    }
    const idx = other.indices;
    if (xf.flipWinding) {
      for (let i = 0; i < idx.length; i += 3) {
        this.indices.push(base + idx[i], base + idx[i + 2], base + idx[i + 1]);
      }
    } else {
      for (let i = 0; i < idx.length; i++) {
        this.indices.push(base + idx[i]);
      }
    }
    return this;
  }

  toGeometry() {
    const vertexCount = this.positions.length / 3;
    const positions = new Float32Array(this.positions);
    const normals = new Float32Array(this.normals);
    const useUint32 = vertexCount > 65535;
    const indices = useUint32 ? new Uint32Array(this.indices) : new Uint16Array(this.indices);
    return { positions, normals, indices, useUint32 };
  }
}

// ---------------------------------------------------------------------------
// Low-Level glTF 2.0 Binary (.glb) Packager
// ---------------------------------------------------------------------------

function align4(n) {
  return (n + 3) & ~3;
}

function makeMaterial({
  name,
  baseColor,
  metallic = 0.5,
  roughness = 0.4,
  emissive = null,
  alphaMode = null,
  doubleSided = false,
}) {
  const mat = {
    name,
    pbrMetallicRoughness: {
      baseColorFactor: baseColor,
      metallicFactor: metallic,
      roughnessFactor: roughness,
    },
  };
  if (emissive) mat.emissiveFactor = emissive;
  if (alphaMode && alphaMode !== 'OPAQUE') mat.alphaMode = alphaMode;
  if (doubleSided) mat.doubleSided = true;
  return mat;
}

/**
 * Pack a complete glTF 2.0 binary (.glb) buffer from materials and mesh/anchor nodes.
 *
 * @param {{
 *   materials: Array<object>,
 *   nodes: Array<{
 *     name: string,
 *     builder?: MeshBuilder,
 *     materialIndex?: number,
 *     translation?: [number, number, number],
 *     rotation?: [number, number, number, number],
 *     scale?: [number, number, number],
 *   }>,
 * }} spec
 * @returns {Uint8Array}
 */
export function packGlb({ materials, nodes }) {
  const binChunks = [];
  let binOffset = 0;
  const bufferViews = [];
  const accessors = [];
  const meshes = [];
  const gltfNodes = [];

  const appendBin = (typedArray, target) => {
    const pad = (4 - (binOffset % 4)) % 4;
    if (pad > 0) {
      binChunks.push(new Uint8Array(pad));
      binOffset += pad;
    }
    const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const viewIndex = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: binOffset,
      byteLength: bytes.byteLength,
      target,
    });
    binChunks.push(bytes);
    binOffset += bytes.byteLength;
    return viewIndex;
  };

  for (const nodeSpec of nodes) {
    const gltfNode = { name: nodeSpec.name };
    if (Array.isArray(nodeSpec.translation)) gltfNode.translation = nodeSpec.translation;
    if (Array.isArray(nodeSpec.rotation)) gltfNode.rotation = nodeSpec.rotation;
    if (Array.isArray(nodeSpec.scale)) gltfNode.scale = nodeSpec.scale;

    if (nodeSpec.builder && nodeSpec.builder.indices.length > 0) {
      const geom = nodeSpec.builder.toGeometry();
      const pos = geom.positions;
      const norm = geom.normals;
      const idx = geom.indices;

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i], y = pos[i + 1], z = pos[i + 2];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }

      let minIdx = Infinity, maxIdx = -Infinity;
      for (let i = 0; i < idx.length; i++) {
        if (idx[i] < minIdx) minIdx = idx[i];
        if (idx[i] > maxIdx) maxIdx = idx[i];
      }

      const posView = appendBin(pos, 34962);
      const posAcc = accessors.length;
      accessors.push({
        bufferView: posView,
        componentType: 5126, // FLOAT
        count: pos.length / 3,
        type: 'VEC3',
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      });

      const normView = appendBin(norm, 34962);
      const normAcc = accessors.length;
      accessors.push({
        bufferView: normView,
        componentType: 5126, // FLOAT
        count: norm.length / 3,
        type: 'VEC3',
      });

      const idxView = appendBin(idx, 34963);
      const idxAcc = accessors.length;
      accessors.push({
        bufferView: idxView,
        componentType: geom.useUint32 ? 5125 : 5123, // UNSIGNED_INT / UNSIGNED_SHORT
        count: idx.length,
        type: 'SCALAR',
        min: [minIdx],
        max: [maxIdx],
      });

      const meshIndex = meshes.length;
      meshes.push({
        name: `${nodeSpec.name}_Mesh`,
        primitives: [
          {
            attributes: { POSITION: posAcc, NORMAL: normAcc },
            indices: idxAcc,
            material: nodeSpec.materialIndex ?? 0,
            mode: 4,
          },
        ],
      });
      gltfNode.mesh = meshIndex;
    }

    gltfNodes.push(gltfNode);
  }

  const binPad = (4 - (binOffset % 4)) % 4;
  if (binPad > 0) {
    binChunks.push(new Uint8Array(binPad));
    binOffset += binPad;
  }

  const rootIndices = gltfNodes.map((_, i) => i);
  const gltf = {
    asset: { version: '2.0', generator: GENERATOR_ID },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: rootIndices }],
    nodes: gltfNodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength: binOffset }],
  };

  const encoder = new TextEncoder();
  const jsonBytes = encoder.encode(JSON.stringify(gltf));
  const jsonPaddedLen = align4(jsonBytes.byteLength);
  const totalLength = 12 + 8 + jsonPaddedLen + 8 + binOffset;

  const out = new Uint8Array(totalLength);
  const view = new DataView(out.buffer);

  // Header
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, GLB_VERSION, true);
  view.setUint32(8, totalLength, true);

  // Chunk 0: JSON (space-padded)
  view.setUint32(12, jsonPaddedLen, true);
  view.setUint32(16, GLB_CHUNK_JSON, true);
  out.set(jsonBytes, 20);
  for (let i = jsonBytes.byteLength; i < jsonPaddedLen; i++) {
    out[20 + i] = 0x20;
  }

  // Chunk 1: BIN (zero-padded)
  const binHeaderOffset = 20 + jsonPaddedLen;
  view.setUint32(binHeaderOffset, binOffset, true);
  view.setUint32(binHeaderOffset + 4, GLB_CHUNK_BIN, true);
  let cursor = binHeaderOffset + 8;
  for (const chunk of binChunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }

  return typeof Buffer !== 'undefined'
    ? Buffer.from(out.buffer, out.byteOffset, out.byteLength)
    : out;
}

// ---------------------------------------------------------------------------
// Shared Industrial PBR Material Presets
// ---------------------------------------------------------------------------

const MAT = {
  skidDark: (name = 'SkidSteel') => makeMaterial({ name, baseColor: [0.13, 0.16, 0.21, 1], metallic: 0.62, roughness: 0.46 }),
  castIron: (name = 'CastIron') => makeMaterial({ name, baseColor: [0.22, 0.29, 0.38, 1], metallic: 0.68, roughness: 0.36 }),
  enamelBlue: (name = 'IndustrialEnamel') => makeMaterial({ name, baseColor: [0.19, 0.31, 0.44, 1], metallic: 0.45, roughness: 0.38 }),
  cabinetGrey: (name = 'NemaCabinet') => makeMaterial({ name, baseColor: [0.27, 0.33, 0.41, 1], metallic: 0.48, roughness: 0.42 }),
  stainless: (name = 'Stainless316L') => makeMaterial({ name, baseColor: [0.64, 0.70, 0.76, 1], metallic: 0.84, roughness: 0.25 }),
  machinedSteel: (name = 'MachinedSteel') => makeMaterial({ name, baseColor: [0.74, 0.78, 0.83, 1], metallic: 0.88, roughness: 0.20 }),
  bronze: (name = 'MachinedBronze') => makeMaterial({ name, baseColor: [0.78, 0.56, 0.24, 1], metallic: 0.84, roughness: 0.26 }),
  copper: (name = 'ElectrolyticCopper') => makeMaterial({ name, baseColor: [0.80, 0.42, 0.20, 1], metallic: 0.88, roughness: 0.22 }),
  safetyAmber: (name = 'SafetyAmber') => makeMaterial({ name, baseColor: [0.92, 0.60, 0.08, 1], metallic: 0.32, roughness: 0.36 }),
  porcelain: (name = 'GlazedPorcelain') => makeMaterial({ name, baseColor: [0.46, 0.27, 0.19, 1], metallic: 0.12, roughness: 0.18 }),
  pvSilicon: (name = 'MonoPvSilicon') => makeMaterial({ name, baseColor: [0.06, 0.14, 0.30, 1], metallic: 0.38, roughness: 0.14 }),
  glass: (name = 'SightGlass') => makeMaterial({ name, baseColor: [0.72, 0.88, 0.98, 0.34], metallic: 0.10, roughness: 0.08, alphaMode: 'BLEND', doubleSided: true }),
  liquidCyan: (name = 'ProcessLiquid') => makeMaterial({ name, baseColor: [0.06, 0.68, 0.94, 0.88], metallic: 0.10, roughness: 0.18, emissive: [0.04, 0.28, 0.42], alphaMode: 'BLEND' }),
  accentCyan: (name = 'TelemetryCyan') => makeMaterial({ name, baseColor: [0.08, 0.68, 0.96, 1], metallic: 0.15, roughness: 0.22, emissive: [0.05, 0.34, 0.52] }),
  accentGreen: (name = 'PowerWaveGreen') => makeMaterial({ name, baseColor: [0.14, 0.82, 0.46, 1], metallic: 0.15, roughness: 0.22, emissive: [0.06, 0.42, 0.20] }),
  ledGreen: (name = 'StatusLed') => makeMaterial({ name, baseColor: [0.14, 0.82, 0.40, 1], metallic: 0.10, roughness: 0.18, emissive: [0.08, 0.56, 0.24] }),
  ledIdle: (name = 'AlarmLed') => makeMaterial({ name, baseColor: [0.36, 0.44, 0.54, 1], metallic: 0.15, roughness: 0.22, emissive: [0.06, 0.08, 0.12] }),
  needleWhite: (name = 'DialNeedle') => makeMaterial({ name, baseColor: [0.95, 0.97, 0.99, 1], metallic: 0.20, roughness: 0.26, emissive: [0.18, 0.22, 0.28] }),
};

// Reusable helper: domed status LED beacon (centered at local origin)
function buildLedBeacon(radius = 0.055) {
  const b = new MeshBuilder();
  b.addCylinder(radius * 0.95, radius * 1.05, radius * 0.55, 14, { pos: [0, -radius * 0.15, 0] });
  b.addSphere(radius * 0.92, 14, 8, { pos: [0, radius * 0.1, 0] }, 0, Math.PI * 0.55);
  return b;
}

// ---------------------------------------------------------------------------
// 1. Centrifugal Pump (centrifugal-pump)
// PART_Impeller, PART_Casing, PART_StatusLed
// PORT_suction, PORT_discharge, PORT_power_in
// ---------------------------------------------------------------------------
function buildCentrifugalPump() {
  const skidAndMotor = new MeshBuilder();
  const hardware = new MeshBuilder();
  const casing = new MeshBuilder();
  const impeller = new MeshBuilder();
  const statusLed = buildLedBeacon(0.052);

  // Heavy welded steel skid (y: 0..0.13)
  skidAndMotor.addSkidBaseplate(1.92, 0.96, 0.13);

  // Motor mounting pedestals & bearing stool
  skidAndMotor.addBox(0.56, 0.16, 0.52, { pos: [-0.46, 0.21, 0] });
  skidAndMotor.addBox(0.32, 0.24, 0.36, { pos: [0.16, 0.25, 0] });
  skidAndMotor.addBox(0.24, 0.18, 0.44, { pos: [0.54, 0.22, 0] });

  // Ribbed horizontal TEFC drive motor (center at [-0.46, 0.56, 0], axis along X)
  skidAndMotor.addCylinder(0.26, 0.26, 0.62, 22, { pos: [-0.46, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  skidAndMotor.addRadialFins(16, 0.255, 0.315, 0.015, 0.56, {
    pos: [-0.46, 0.56, 0],
    rot: [0, 0, Math.PI / 2],
  });
  // Motor front/rear endbells & perforated fan cowl (lathed)
  const cowlProf = [
    [0, 0], [0.22, 0], [0.27, 0.04], [0.27, 0.16], [0.25, 0.20], [0.25, 0.22], [0, 0.22],
  ];
  skidAndMotor.addLathe(cowlProf, 20, { pos: [-0.98, 0.56, 0], rot: [0, 0, -Math.PI / 2] });
  skidAndMotor.addLathe(
    [[0, 0], [0.25, 0], [0.25, 0.06], [0.19, 0.10], [0.14, 0.11], [0, 0.11]],
    20,
    { pos: [-0.15, 0.56, 0], rot: [0, 0, -Math.PI / 2] }
  );

  // Motor terminal junction box + conduit entry
  skidAndMotor.addBeveledBox(0.20, 0.16, 0.20, 0.014, { pos: [-0.42, 0.93, 0.18] });
  skidAndMotor.addCylinder(0.032, 0.032, 0.10, 10, { pos: [-0.42, 1.03, 0.22] });
  // Coupling guard arch
  skidAndMotor.addHollowCylinder(0.15, 0.12, 0.26, 16, { pos: [0.06, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  // Status beacon pedestal
  skidAndMotor.addCylinder(0.028, 0.036, 0.22, 12, { pos: [0.80, 0.24, 0.36] });

  // PART_Casing: sculpted cast-iron spiral volute scroll casing (at [0.54, 0.56, 0])
  const voluteProf = [
    [0.14, -0.15], [0.28, -0.15], [0.36, -0.11], [0.39, -0.05],
    [0.39, 0.05], [0.36, 0.11], [0.28, 0.15], [0.14, 0.15],
  ];
  casing.addLathe(voluteProf, 26, { rot: [0, 0, Math.PI / 2] });
  // Discharge volute tangential throat boss
  casing.addBeveledBox(0.22, 0.36, 0.24, 0.024, { pos: [0, 0.36, -0.10] });
  // Suction eye transition cone
  casing.addCylinder(0.15, 0.20, 0.22, 20, { pos: [0.20, 0, 0], rot: [0, 0, Math.PI / 2] });
  // Radial stiffening ribs on volute housing
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    casing.addBox(0.26, 0.022, 0.08, {
      pos: [0, Math.cos(a) * 0.34, Math.sin(a) * 0.34],
      rot: [-a, 0, 0],
    });
  }

  // Hardware: machined stainless flanges, bolt circles, shaft, pressure gauge
  hardware.addCylinder(0.055, 0.055, 0.56, 14, { pos: [0.20, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  // Casing perimeter bolt circle (12 hex bolts around volute)
  hardware.addBoltCircle(12, 0.33, 0.016, 0.34, { pos: [0.54, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  // Suction pipe + ANSI bolted flange (+X side)
  hardware.addCylinder(0.11, 0.11, 0.18, 18, { pos: [0.84, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  hardware.addFlangeWithBolts(0.20, 0.10, 0.042, 8, { pos: [0.94, 0.56, 0], rot: [0, 0, -Math.PI / 2] }, 16);
  // Discharge vertical riser + ANSI bolted flange (+Y top)
  hardware.addCylinder(0.095, 0.095, 0.34, 18, { pos: [0.54, 1.12, -0.10] });
  hardware.addFlangeWithBolts(0.18, 0.085, 0.042, 8, { pos: [0.54, 1.30, -0.10] }, 16);
  // Lifting eyebolt on motor + discharge pressure gauge
  hardware.addTorus(0.055, 0.015, 14, 8, { pos: [-0.46, 0.92, 0], rot: [Math.PI / 2, 0, 0] });
  hardware.addCylinder(0.014, 0.014, 0.14, 8, { pos: [0.54, 1.12, 0.08], rot: [Math.PI / 2, 0, 0] });
  hardware.addCylinder(0.065, 0.065, 0.04, 16, { pos: [0.54, 1.12, 0.16], rot: [Math.PI / 2, 0, 0] });

  // PART_Impeller: 6-blade curved bronze impeller visible at suction inspection collar
  impeller.addCurvedImpeller(6, 0.075, 0.24, 0.11);

  return packGlb({
    materials: [
      MAT.skidDark('SkidMotorSteel'),
      MAT.stainless('FlangesHardware'),
      MAT.enamelBlue('VoluteCasing'),
      MAT.bronze('BronzeImpeller'),
      MAT.ledGreen('StatusLed'),
    ],
    nodes: [
      { name: 'Assembly_SkidMotor', builder: skidAndMotor, materialIndex: 0 },
      { name: 'Assembly_Hardware', builder: hardware, materialIndex: 1 },
      { name: 'PART_Casing', builder: casing, materialIndex: 2, translation: [0.54, 0.56, 0] },
      { name: 'PART_Impeller', builder: impeller, materialIndex: 3, translation: [0.72, 0.56, 0] },
      { name: 'PART_StatusLed', builder: statusLed, materialIndex: 4, translation: [0.80, 0.37, 0.36] },
      { name: 'PORT_suction', translation: [0.96, 0.56, 0] },
      { name: 'PORT_discharge', translation: [0.54, 1.33, -0.10] },
      { name: 'PORT_power_in', translation: [-0.42, 1.08, 0.22] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 2. Storage Tank (storage-tank)
// PART_LiquidLevel, PART_HighAlarmLed, PART_LowAlarmLed
// PORT_inlet, PORT_outlet, PORT_vent
// ---------------------------------------------------------------------------
function buildStorageTank() {
  const vessel = new MeshBuilder();
  const hardware = new MeshBuilder();
  const sightGlass = new MeshBuilder();
  const liquid = new MeshBuilder();
  const highLed = buildLedBeacon(0.052);
  const lowLed = buildLedBeacon(0.052);

  // Heavy base skirt ring resting on y = 0 + 12 anchor bolts
  vessel.addHollowCylinder(0.76, 0.60, 0.06, 22, { pos: [0, 0.03, 0] }, 0.01);
  vessel.addHollowCylinder(0.68, 0.62, 0.32, 22, { pos: [0, 0.22, 0] });
  hardware.addBoltCircle(10, 0.71, 0.018, 0.08, { pos: [0, 0.06, 0] });

  // Torispherical domed vertical vessel profile (y: 0.34 .. 2.28)
  const tankProf = [];
  for (let i = 0; i <= 5; i++) {
    const a = (i / 5) * (Math.PI * 0.5);
    tankProf.push([0.66 * Math.sin(a), 0.52 - 0.18 * Math.cos(a)]);
  }
  tankProf.push([0.66, 0.52], [0.66, 1.00], [0.678, 1.02], [0.678, 1.05], [0.66, 1.07]);
  tankProf.push([0.66, 1.50], [0.678, 1.52], [0.678, 1.55], [0.66, 1.57], [0.66, 1.98]);
  for (let i = 1; i <= 6; i++) {
    const a = (i / 6) * (Math.PI * 0.5);
    tankProf.push([0.66 * Math.cos(a), 1.98 + 0.30 * Math.sin(a)]);
  }
  vessel.addLathe(tankProf, 26);

  // Top manway hatch with bolted cover
  vessel.addCylinder(0.18, 0.18, 0.16, 16, { pos: [-0.26, 2.24, 0.18] });
  hardware.addFlangeWithBolts(0.24, 0.14, 0.038, 6, { pos: [-0.26, 2.33, 0.18] }, 14);
  hardware.addCylinder(0.20, 0.20, 0.025, 16, { pos: [-0.26, 2.36, 0.18] });

  // Top vent gooseneck nozzle (PORT_vent)
  hardware.addCylinder(0.065, 0.065, 0.24, 14, { pos: [0, 2.36, 0] });
  hardware.addFlangeWithBolts(0.13, 0.055, 0.032, 6, { pos: [0, 2.48, 0] }, 14);

  // Inlet nozzle (left upper -X) & Outlet nozzle (right lower +X)
  hardware.addCylinder(0.075, 0.075, 0.26, 14, { pos: [-0.74, 1.82, 0], rot: [0, 0, Math.PI / 2] });
  hardware.addFlangeWithBolts(0.15, 0.065, 0.036, 6, { pos: [-0.87, 1.82, 0], rot: [0, 0, Math.PI / 2] }, 14);

  hardware.addCylinder(0.085, 0.085, 0.26, 14, { pos: [0.74, 0.58, 0], rot: [0, 0, Math.PI / 2] });
  hardware.addFlangeWithBolts(0.16, 0.075, 0.038, 6, { pos: [0.87, 0.58, 0], rot: [0, 0, -Math.PI / 2] }, 14);

  // Side catwalk steel ladder with safety cage (on -Z / -X side)
  hardware.addLadderWithCage(2.26, 0.34, 8, true, { pos: [-0.52, 0, -0.56], rot: [0, -Math.PI * 0.75, 0] });

  // Top roof perimeter safety handrail
  hardware.addTorus(0.56, 0.015, 20, 6, { pos: [0, 2.46, 0] });
  hardware.addTorus(0.56, 0.013, 20, 6, { pos: [0, 2.34, 0] });
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    hardware.addCylinder(0.015, 0.015, 0.34, 6, { pos: [Math.cos(a) * 0.56, 2.30, Math.sin(a) * 0.56] });
  }

  // Front armored sight-glass column frame (+Z face) + HH/LL alarm brackets
  hardware.addBeveledBox(0.24, 1.46, 0.10, 0.012, { pos: [0, 1.24, 0.67] });
  for (let i = 0; i <= 10; i++) {
    hardware.addBox(0.045, 0.012, 0.025, { pos: [0.10, 0.60 + i * 0.128, 0.72] });
  }
  sightGlass.addBox(0.14, 1.38, 0.028, { pos: [0, 1.24, 0.725] });

  hardware.addBox(0.18, 0.04, 0.04, { pos: [0.66, 1.84, 0.30], rot: [0, -0.42, 0] });
  hardware.addBox(0.18, 0.04, 0.04, { pos: [0.66, 0.68, 0.30], rot: [0, -0.42, 0] });

  // PART_LiquidLevel: centered vertically at local y = 0 (-0.64 .. +0.64 => height 1.28m)
  liquid.addCylinder(0.056, 0.056, 1.28, 16, { pos: [0, 0, 0] });
  liquid.addBox(0.11, 1.28, 0.05, { pos: [0, 0, 0.01] });

  return packGlb({
    materials: [
      MAT.stainless('VesselStainless'),
      MAT.skidDark('NozzlesLadderTrim'),
      MAT.glass('SightGlassWindow'),
      MAT.liquidCyan('LiquidColumn'),
      MAT.ledIdle('HighAlarmLed'),
      MAT.ledIdle('LowAlarmLed'),
    ],
    nodes: [
      { name: 'Assembly_Vessel', builder: vessel, materialIndex: 0 },
      { name: 'Assembly_Hardware', builder: hardware, materialIndex: 1 },
      { name: 'Assembly_Glass', builder: sightGlass, materialIndex: 2 },
      { name: 'PART_LiquidLevel', builder: liquid, materialIndex: 3, translation: [0, 1.24, 0.69] },
      { name: 'PART_HighAlarmLed', builder: highLed, materialIndex: 4, translation: [0.75, 1.88, 0.34] },
      { name: 'PART_LowAlarmLed', builder: lowLed, materialIndex: 5, translation: [0.75, 0.72, 0.34] },
      { name: 'PORT_inlet', translation: [-0.90, 1.82, 0] },
      { name: 'PORT_outlet', translation: [0.90, 0.58, 0] },
      { name: 'PORT_vent', translation: [0, 2.52, 0] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 3. Control Valve (control-valve)
// PART_ValveDisc, PART_ActuatorStem, PART_StatusLed
// PORT_inlet, PORT_outlet, PORT_control_signal
// ---------------------------------------------------------------------------
function buildControlValve() {
  const valveBody = new MeshBuilder();
  const actuator = new MeshBuilder();
  const trim = new MeshBuilder();
  const valveDisc = new MeshBuilder();
  const actuatorStem = new MeshBuilder();
  const statusLed = buildLedBeacon(0.048);

  // Ground support cradle saddle resting at y = 0
  valveBody.addSkidBaseplate(0.96, 0.64, 0.10);
  valveBody.addBeveledBox(0.36, 0.24, 0.34, 0.015, { pos: [0, 0.22, 0] });

  // Heavy contoured cast-iron valve body chamber (center at [0, 0.56, 0])
  valveBody.addSphere(0.30, 22, 14, { pos: [0, 0.56, 0] });
  valveBody.addCylinder(0.18, 0.18, 1.32, 20, { pos: [0, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  // Front inspection port collar showing PART_ValveDisc clearly
  valveBody.addHollowCylinder(0.22, 0.16, 0.16, 20, { pos: [0, 0.56, 0.24], rot: [Math.PI / 2, 0, 0] }, 0.012);
  trim.addBoltCircle(8, 0.19, 0.014, 0.05, { pos: [0, 0.56, 0.32], rot: [Math.PI / 2, 0, 0] });

  // Dual ANSI bolted pipe flanges (inlet -X, outlet +X)
  trim.addFlangeWithBolts(0.31, 0.16, 0.055, 8, { pos: [-0.68, 0.56, 0], rot: [0, 0, Math.PI / 2] }, 18);
  trim.addFlangeWithBolts(0.31, 0.16, 0.055, 8, { pos: [0.68, 0.56, 0], rot: [0, 0, -Math.PI / 2] }, 18);

  // Bolted bonnet neck + twin yoke columns (y: 0.78 .. 1.36)
  valveBody.addCylinder(0.14, 0.19, 0.20, 18, { pos: [0, 0.86, 0] });
  trim.addFlangeWithBolts(0.22, 0.11, 0.036, 8, { pos: [0, 0.96, 0] }, 16);
  for (const sx of [-1, 1]) {
    valveBody.addBox(0.06, 0.42, 0.08, { pos: [sx * 0.14, 1.16, 0] });
  }
  valveBody.addBeveledBox(0.36, 0.06, 0.14, 0.008, { pos: [0, 1.36, 0] });

  // Pneumatic diaphragm actuator dome (lathed bell housing with clamped flange + 12 bolts)
  const domeProf = [
    [0.08, 0], [0.16, 0.02], [0.34, 0.08], [0.38, 0.14], [0.43, 0.14], [0.43, 0.20],
    [0.38, 0.20], [0.35, 0.28], [0.24, 0.34], [0.10, 0.36], [0, 0.36],
  ];
  actuator.addLathe(domeProf, 24, { pos: [0, 1.38, 0] });
  trim.addBoltCircle(12, 0.405, 0.012, 0.09, { pos: [0, 1.55, 0] });

  // Smart electro-pneumatic positioner box + gauges + air tubing on side
  actuator.addBeveledBox(0.22, 0.24, 0.18, 0.014, { pos: [0.28, 1.18, 0.10] });
  trim.addCylinder(0.042, 0.042, 0.032, 14, { pos: [0.24, 1.22, 0.20], rot: [Math.PI / 2, 0, 0] });
  trim.addCylinder(0.042, 0.042, 0.032, 14, { pos: [0.33, 1.22, 0.20], rot: [Math.PI / 2, 0, 0] });
  trim.addSweptTube(
    [[0.28, 1.30, 0.10], [0.28, 1.44, 0.10], [0.16, 1.48, 0.08]],
    0.012,
    8
  );

  // Side manual override handwheel (torus + 4 spokes)
  trim.addCylinder(0.035, 0.035, 0.24, 12, { pos: [-0.26, 1.18, 0], rot: [0, 0, Math.PI / 2] });
  trim.addTorus(0.18, 0.022, 20, 8, { pos: [-0.38, 1.18, 0], rot: [0, 0, Math.PI / 2] });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    trim.addCylinder(0.012, 0.012, 0.34, 6, {
      pos: [-0.38, 1.18, 0],
      rot: [a, 0, 0],
    });
  }

  // PART_ValveDisc: pivoted at [0, 0.56, 0.28] so rotation.z visibly swings the throttle disc & vane
  valveDisc.addCylinder(0.14, 0.14, 0.028, 22, { rot: [Math.PI / 2, 0, 0] });
  valveDisc.addBeveledBox(0.24, 0.042, 0.055, 0.008, { pos: [0, 0, 0.02] });
  valveDisc.addCylinder(0.042, 0.042, 0.08, 14, { rot: [Math.PI / 2, 0, 0] });

  // PART_ActuatorStem: polished rising stem + travel pointer inside yoke window
  actuatorStem.addCylinder(0.028, 0.028, 0.44, 14);
  actuatorStem.addBeveledBox(0.18, 0.026, 0.045, 0.005, { pos: [0.05, 0.02, 0.03] });

  return packGlb({
    materials: [
      MAT.castIron('ValveBodyIron'),
      MAT.enamelBlue('PneumaticActuator'),
      MAT.stainless('FlangesHardware'),
      MAT.safetyAmber('ThrottleDisc'),
      MAT.machinedSteel('ActuatorStem'),
      MAT.ledGreen('StatusLed'),
    ],
    nodes: [
      { name: 'Assembly_Body', builder: valveBody, materialIndex: 0 },
      { name: 'Assembly_Actuator', builder: actuator, materialIndex: 1 },
      { name: 'Assembly_Hardware', builder: trim, materialIndex: 2 },
      { name: 'PART_ValveDisc', builder: valveDisc, materialIndex: 3, translation: [0, 0.56, 0.28] },
      { name: 'PART_ActuatorStem', builder: actuatorStem, materialIndex: 4, translation: [0, 1.16, 0] },
      { name: 'PART_StatusLed', builder: statusLed, materialIndex: 5, translation: [0, 1.77, 0] },
      { name: 'PORT_inlet', translation: [-0.72, 0.56, 0] },
      { name: 'PORT_outlet', translation: [0.72, 0.56, 0] },
      { name: 'PORT_control_signal', translation: [0.40, 1.18, 0.10] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 4. VFD Motor Drive (vfd-motor)
// PART_Rotor, PART_FreqBar, PART_StatusLed
// PORT_power_in, PORT_shaft_out, PORT_modbus_comm
// ---------------------------------------------------------------------------
function buildVfdMotor() {
  const frameAndCab = new MeshBuilder();
  const hardware = new MeshBuilder();
  const rotor = new MeshBuilder();
  const freqBar = new MeshBuilder();
  const statusLed = buildLedBeacon(0.050);

  // Welded skid baseplate (y: 0..0.13)
  frameAndCab.addSkidBaseplate(2.06, 1.04, 0.13);

  // Side-mounted NEMA VFD control cabinet (left side, x: -0.92 .. -0.32)
  frameAndCab.addBeveledBox(0.58, 1.12, 0.64, 0.022, { pos: [-0.62, 0.69, 0] });
  // Recessed front bezel frame + keypad panel
  frameAndCab.addBeveledBox(0.46, 0.96, 0.04, 0.01, { pos: [-0.62, 0.69, 0.33] });
  // Rear VFD extruded heatsink cooling fins (10 vertical fins)
  for (let i = 0; i < 10; i++) {
    const fx = -0.84 + i * 0.048;
    hardware.addBeveledBox(0.016, 0.98, 0.12, 0.004, { pos: [fx, 0.69, -0.37] });
  }
  // VFD rotary disconnect handle & tactile keypad buttons
  hardware.addBeveledBox(0.09, 0.09, 0.05, 0.008, { pos: [-0.48, 0.42, 0.36] });
  hardware.addBeveledBox(0.14, 0.028, 0.04, 0.005, { pos: [-0.48, 0.42, 0.40], rot: [0, 0, 0.45] });
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      hardware.addBeveledBox(0.042, 0.032, 0.02, 0.004, { pos: [-0.74 + c * 0.06, 0.44 - r * 0.05, 0.36] });
    }
  }
  // Conduit elbow from VFD cabinet to motor terminal box
  hardware.addSweptTube(
    [[-0.32, 0.88, 0], [-0.14, 0.88, 0], [0.06, 0.94, 0], [0.22, 0.94, 0]],
    0.032,
    14
  );

  // Heavy ribbed TEFC induction motor (right side, center at [0.28, 0.56, 0])
  frameAndCab.addBeveledBox(0.72, 0.16, 0.56, 0.014, { pos: [0.28, 0.21, 0] });
  frameAndCab.addCylinder(0.30, 0.30, 0.78, 30, { pos: [0.28, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  frameAndCab.addRadialFins(18, 0.295, 0.365, 0.016, 0.70, {
    pos: [0.28, 0.56, 0],
    rot: [0, 0, Math.PI / 2],
  });
  // Rear fan cowl & front drive-end shield (lathed)
  frameAndCab.addLathe(
    [[0, 0], [0.24, 0], [0.31, 0.05], [0.31, 0.18], [0.29, 0.20], [0, 0.20]],
    28,
    { pos: [-0.30, 0.56, 0], rot: [0, 0, -Math.PI / 2] }
  );
  frameAndCab.addLathe(
    [[0, 0], [0.29, 0], [0.29, 0.06], [0.21, 0.12], [0.13, 0.13], [0, 0.13]],
    28,
    { pos: [0.67, 0.56, 0], rot: [0, 0, -Math.PI / 2] }
  );
  // Top motor terminal box & lifting lug
  frameAndCab.addBeveledBox(0.24, 0.16, 0.24, 0.014, { pos: [0.28, 0.98, 0] });
  hardware.addBoltCircle(10, 0.25, 0.014, 0.04, { pos: [0.69, 0.56, 0], rot: [0, 0, Math.PI / 2] });
  hardware.addCylinder(0.032, 0.032, 0.10, 14, { pos: [-0.62, 1.30, -0.10] }); // top power gland
  hardware.addCylinder(0.024, 0.024, 0.10, 12, { pos: [-0.62, 0.18, 0.34], rot: [Math.PI / 2, 0, 0] }); // modbus gland

  // PART_Rotor: protruding keyed drive shaft + bolted flexible coupling hub (pivoted at [0.84, 0.56, 0])
  rotor.addCylinder(0.068, 0.068, 0.44, 24, { pos: [0.10, 0, 0], rot: [0, 0, Math.PI / 2] });
  // Machined keyway bar
  rotor.addBeveledBox(0.18, 0.026, 0.026, 0.004, { pos: [0.20, 0.068, 0] });
  // Flexible coupling flange with 6 bolts & visual index vanes
  rotor.addCylinder(0.155, 0.155, 0.065, 24, { pos: [0.0, 0, 0], rot: [0, 0, Math.PI / 2] });
  rotor.addBoltCircle(6, 0.115, 0.015, 0.09, { pos: [0.0, 0, 0], rot: [0, 0, Math.PI / 2] });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU;
    rotor.addBeveledBox(0.025, 0.11, 0.024, 0.004, {
      pos: [0.04, Math.cos(a) * 0.095, Math.sin(a) * 0.095],
      rot: [-a, 0, 0],
    });
  }

  // PART_FreqBar: centered vertically (height 0.44m) on VFD faceplate
  freqBar.addBeveledBox(0.18, 0.44, 0.035, 0.006);

  return packGlb({
    materials: [
      MAT.cabinetGrey('VfdMotorHousing'),
      MAT.stainless('HeatsinkHardware'),
      MAT.machinedSteel('DriveRotorShaft'),
      MAT.accentCyan('FreqDisplayBar'),
      MAT.ledGreen('StatusLed'),
    ],
    nodes: [
      { name: 'Assembly_Housing', builder: frameAndCab, materialIndex: 0 },
      { name: 'Assembly_Hardware', builder: hardware, materialIndex: 1 },
      { name: 'PART_Rotor', builder: rotor, materialIndex: 2, translation: [0.84, 0.56, 0] },
      { name: 'PART_FreqBar', builder: freqBar, materialIndex: 3, translation: [-0.62, 0.84, 0.36] },
      { name: 'PART_StatusLed', builder: statusLed, materialIndex: 4, translation: [-0.62, 1.29, 0.24] },
      { name: 'PORT_power_in', translation: [-0.62, 1.36, -0.10] },
      { name: 'PORT_shaft_out', translation: [1.14, 0.56, 0] },
      { name: 'PORT_modbus_comm', translation: [-0.62, 0.18, 0.40] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 5. Switchgear Circuit Breaker (switchgear-breaker)
// PART_BreakerArm, PART_ClosedLed, PART_TripLed
// PORT_bus_in, PORT_feeder_out, PORT_trip_signal
// ---------------------------------------------------------------------------
function buildSwitchgearBreaker() {
  const cubicle = new MeshBuilder();
  const busbars = new MeshBuilder();
  const trim = new MeshBuilder();
  const breakerArm = new MeshBuilder();
  const closedLed = buildLedBeacon(0.048);
  const tripLed = buildLedBeacon(0.048);

  // Heavy plinth base resting on y = 0 (y: 0..0.14)
  cubicle.addSkidBaseplate(1.26, 1.04, 0.14);

  // Main MV/LV switchgear cabinet enclosure (y: 0.14..2.08)
  cubicle.addBeveledBox(1.18, 1.94, 0.96, 0.022, { pos: [0, 1.11, 0] });
  // Recessed upper relay compartment door & lower breaker drawout door
  cubicle.addBeveledBox(1.04, 0.62, 0.04, 0.012, { pos: [0, 1.66, 0.49] });
  cubicle.addBeveledBox(1.04, 1.12, 0.04, 0.012, { pos: [0, 0.74, 0.49] });

  // Upper & lower cooling ventilation louvers (2 x 8 angled slats)
  for (let i = 0; i < 8; i++) {
    cubicle.addBox(0.42, 0.022, 0.035, { pos: [0.22, 0.30 + i * 0.045, 0.515], rot: [0.35, 0, 0] });
    cubicle.addBox(0.42, 0.022, 0.035, { pos: [0.22, 1.48 + i * 0.045, 0.515], rot: [0.35, 0, 0] });
  }
  // Top arc-chute exhaust plenum shroud
  cubicle.addBeveledBox(1.06, 0.14, 0.76, 0.015, { pos: [0, 2.13, 0] });

  // 3-phase heavy copper busbars (top bus_in & rear/bottom feeder_out)
  for (let p = -1; p <= 1; p++) {
    busbars.addBeveledBox(0.08, 0.30, 0.03, 0.005, { pos: [p * 0.24, 2.24, 0] });
    busbars.addBeveledBox(0.08, 0.04, 0.28, 0.005, { pos: [p * 0.24, 0.26, -0.56] });
    // Ribbed porcelain standoff insulators for MV bus stubs
    trim.addPorcelainBushing(0.18, 0.052, 3, { pos: [p * 0.24, 2.16, 0] }, 14);
    trim.addCylinder(0.055, 0.055, 0.07, 14, { pos: [p * 0.24, 0.26, -0.49], rot: [Math.PI / 2, 0, 0] });
  }
  // Front schematic copper mimic bus strip + ground busbar along plinth
  busbars.addBox(0.032, 0.56, 0.018, { pos: [0.16, 1.02, 0.52] });
  busbars.addBeveledBox(1.12, 0.04, 0.025, 0.004, { pos: [0, 0.17, -0.49] });

  // Protection relay bezel, gauges, hinges, racking screw port, pushbuttons, side signal gland
  trim.addBeveledBox(0.38, 0.30, 0.05, 0.01, { pos: [-0.24, 1.70, 0.52] });
  // 3 analog ammeter dials across upper relay door
  for (let i = -1; i <= 1; i++) {
    trim.addHollowCylinder(0.052, 0.038, 0.024, 16, { pos: [0.22 + i * 0.13, 1.88, 0.52], rot: [Math.PI / 2, 0, 0] });
  }
  for (const hy of [0.40, 1.08, 1.52, 1.88]) {
    trim.addCylinder(0.022, 0.022, 0.09, 12, { pos: [-0.54, hy, 0.50] });
  }
  // Close/Open pushbuttons & spring-charge window + drawout racking port
  trim.addCylinder(0.032, 0.032, 0.035, 16, { pos: [-0.28, 0.92, 0.52], rot: [Math.PI / 2, 0, 0] });
  trim.addCylinder(0.032, 0.032, 0.035, 16, { pos: [-0.14, 0.92, 0.52], rot: [Math.PI / 2, 0, 0] });
  trim.addBeveledBox(0.24, 0.14, 0.03, 0.006, { pos: [-0.21, 0.72, 0.52] });
  trim.addHollowCylinder(0.048, 0.028, 0.04, 14, { pos: [-0.21, 0.44, 0.52], rot: [Math.PI / 2, 0, 0] });
  trim.addCylinder(0.028, 0.028, 0.10, 12, { pos: [0.62, 1.24, 0], rot: [0, 0, Math.PI / 2] });
  // Side lifting lugs
  for (const sx of [-0.59, 0.59]) {
    trim.addTorus(0.055, 0.015, 14, 8, { pos: [sx, 2.02, 0], rot: [0, Math.PI / 2, 0] });
  }

  // PART_BreakerArm: pivoted at mechanism hub [0.16, 1.02, 0.54]
  breakerArm.addCylinder(0.07, 0.07, 0.06, 20, { rot: [Math.PI / 2, 0, 0] });
  breakerArm.addBeveledBox(0.055, 0.34, 0.042, 0.008, { pos: [0, 0.15, 0.04] });
  breakerArm.addCylinder(0.03, 0.03, 0.16, 14, { pos: [0, 0.31, 0.09], rot: [0, 0, Math.PI / 2] });

  return packGlb({
    materials: [
      MAT.cabinetGrey('SwitchgearCubicle'),
      MAT.copper('CopperBus'),
      MAT.stainless('DoorHardware'),
      MAT.safetyAmber('BreakerHandle'),
      MAT.ledGreen('ClosedLed'),
      MAT.ledIdle('TripLed'),
    ],
    nodes: [
      { name: 'Assembly_Cubicle', builder: cubicle, materialIndex: 0 },
      { name: 'Assembly_CopperBus', builder: busbars, materialIndex: 1 },
      { name: 'Assembly_Trim', builder: trim, materialIndex: 2 },
      { name: 'PART_BreakerArm', builder: breakerArm, materialIndex: 3, translation: [0.16, 1.02, 0.54] },
      { name: 'PART_ClosedLed', builder: closedLed, materialIndex: 4, translation: [-0.30, 1.28, 0.53] },
      { name: 'PART_TripLed', builder: tripLed, materialIndex: 5, translation: [-0.14, 1.28, 0.53] },
      { name: 'PORT_bus_in', translation: [0, 2.38, 0] },
      { name: 'PORT_feeder_out', translation: [0, 0.26, -0.70] },
      { name: 'PORT_trip_signal', translation: [0.68, 1.24, 0] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 6. Power Transformer (transformer-unit)
// PART_PrimaryCoil, PART_SecondaryCoil, PART_TempLed
// PORT_hv_in, PORT_lv_out
// ---------------------------------------------------------------------------
function buildTransformerUnit() {
  const tankAndRads = new MeshBuilder();
  const bushings = new MeshBuilder();
  const primaryCoil = new MeshBuilder();
  const secondaryCoil = new MeshBuilder();
  const tempLed = buildLedBeacon(0.052);

  // Heavy I-beam steel skid (y: 0..0.14)
  tankAndRads.addSkidBaseplate(1.94, 1.38, 0.14);

  // Main oil-filled transformer tank (y: 0.14..1.46)
  tankAndRads.addBeveledBox(1.18, 1.32, 0.92, 0.025, { pos: [0, 0.80, 0] });
  // Bolted top cover flange + 12 perimeter hex bolts
  tankAndRads.addBeveledBox(1.28, 0.06, 1.02, 0.012, { pos: [0, 1.46, 0] });
  for (let i = 0; i < 6; i++) {
    const x = -0.56 + i * 0.224;
    for (const sz of [-0.47, 0.47]) {
      tankAndRads.addHexBolt(0.018, 0.09, { pos: [x, 1.48, sz] });
    }
  }
  // Vertical reinforcing tank ribs
  for (const x of [-0.42, 0, 0.42]) {
    for (const sz of [-0.47, 0.47]) {
      tankAndRads.addBox(0.045, 1.24, 0.035, { pos: [x, 0.80, sz] });
    }
  }

  // Twin corrugated oil-cooling radiator banks on left (-X) and right (+X) sides
  tankAndRads.addRadiatorBank(6, 0.34, 1.04, 0.026, 0.135, {
    pos: [-0.79, 0.82, 0],
    rot: [0, -Math.PI / 2, 0],
  });
  tankAndRads.addRadiatorBank(6, 0.34, 1.04, 0.026, 0.135, {
    pos: [0.79, 0.82, 0],
    rot: [0, Math.PI / 2, 0],
  });

  // Top cylindrical oil conservator expansion tank + support brackets + Buchholz pipe
  tankAndRads.addCylinder(0.18, 0.18, 1.08, 16, { pos: [0, 1.88, -0.28], rot: [0, 0, Math.PI / 2] });
  tankAndRads.addSphere(0.18, 12, 6, { pos: [-0.54, 1.88, -0.28], rot: [0, 0, Math.PI / 2] }, 0, Math.PI * 0.5);
  tankAndRads.addSphere(0.18, 12, 6, { pos: [0.54, 1.88, -0.28], rot: [0, 0, -Math.PI / 2] }, 0, Math.PI * 0.5);
  for (const sx of [-0.36, 0.36]) {
    tankAndRads.addBox(0.045, 0.36, 0.045, { pos: [sx, 1.66, -0.28] });
  }
  tankAndRads.addSweptTube(
    [[0.22, 1.48, -0.10], [0.22, 1.66, -0.18], [0.22, 1.72, -0.28]],
    0.036,
    8
  );
  // Front marshalling & oil temperature gauge cabinet
  tankAndRads.addBeveledBox(0.38, 0.48, 0.20, 0.015, { pos: [0.34, 0.88, 0.55] });
  tankAndRads.addCylinder(0.075, 0.075, 0.04, 14, { pos: [-0.26, 1.18, 0.48], rot: [Math.PI / 2, 0, 0] });

  // 3 tall multi-shed HV porcelain bushings (+Z front row) + 3 medium LV porcelain bushings (-Z rear row)
  for (let i = -1; i <= 1; i++) {
    const bx = i * 0.34;
    tankAndRads.addCylinder(0.095, 0.115, 0.14, 12, { pos: [bx, 1.54, 0.24] });
    bushings.addPorcelainBushing(0.68, 0.078, 4, { pos: [bx, 1.60, 0.24] }, 10);
    tankAndRads.addCylinder(0.075, 0.09, 0.10, 10, { pos: [bx, 1.52, -0.02] });
    bushings.addPorcelainBushing(0.42, 0.062, 3, { pos: [bx, 1.56, -0.02] }, 10);
  }

  // PART_PrimaryCoil: HV copper winding collector rings & corona terminal bar (front HV side)
  for (let i = -1; i <= 1; i++) {
    primaryCoil.addTorus(0.115, 0.022, 14, 7, { pos: [i * 0.34, 0.24, 0] });
    primaryCoil.addTorus(0.105, 0.018, 12, 7, { pos: [i * 0.34, 0.04, 0] });
    primaryCoil.addCylinder(0.028, 0.028, 0.16, 10, { pos: [i * 0.34, 0.34, 0] });
  }
  primaryCoil.addBeveledBox(0.84, 0.038, 0.042, 0.006, { pos: [0, 0.42, 0] });

  // PART_SecondaryCoil: LV copper winding busbar bridge & terminal rings (LV side)
  for (let i = -1; i <= 1; i++) {
    secondaryCoil.addTorus(0.092, 0.020, 12, 7, { pos: [i * 0.34, 0.10, 0] });
    secondaryCoil.addCylinder(0.026, 0.026, 0.14, 10, { pos: [i * 0.34, 0.20, 0] });
  }
  secondaryCoil.addBeveledBox(0.82, 0.042, 0.045, 0.006, { pos: [0, 0.28, 0] });

  return packGlb({
    materials: [
      MAT.castIron('TransformerTank'),
      MAT.porcelain('HvPorcelainBushings'),
      MAT.copper('PrimaryHvCoil'),
      MAT.accentCyan('SecondaryLvCoil'),
      MAT.ledGreen('ThermalLed'),
    ],
    nodes: [
      { name: 'Assembly_TankRadiators', builder: tankAndRads, materialIndex: 0 },
      { name: 'Assembly_Porcelain', builder: bushings, materialIndex: 1 },
      { name: 'PART_PrimaryCoil', builder: primaryCoil, materialIndex: 2, translation: [0, 1.94, 0.24] },
      { name: 'PART_SecondaryCoil', builder: secondaryCoil, materialIndex: 3, translation: [0, 1.82, -0.02] },
      { name: 'PART_TempLed', builder: tempLed, materialIndex: 4, translation: [0.34, 1.16, 0.56] },
      { name: 'PORT_hv_in', translation: [0, 2.38, 0.24] },
      { name: 'PORT_lv_out', translation: [0, 2.12, -0.02] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 7. Solar PV Inverter (solar-inverter)
// PART_PowerFlow, PART_MpptBar, PART_GridLed
// PORT_dc_pv_in, PORT_ac_grid_out, PORT_comm_bus
// ---------------------------------------------------------------------------
function buildSolarInverter() {
  const rackAndCab = new MeshBuilder();
  const pvGlass = new MeshBuilder();
  const trim = new MeshBuilder();
  const powerFlow = new MeshBuilder();
  const mpptBar = new MeshBuilder();
  const gridLed = buildLedBeacon(0.048);

  // Heavy galvanized steel ground frame & concrete footings (resting on y = 0)
  for (const sx of [-0.88, -0.18, 0.66]) {
    for (const sz of [-0.46, 0.46]) {
      rackAndCab.addBeveledBox(0.20, 0.10, 0.20, 0.012, { pos: [sx, 0.05, sz] });
      trim.addHexBolt(0.018, 0.13, { pos: [sx, 0.07, sz] });
    }
  }
  // A-frame PV racking posts & inclined purlins (left side x: -1.04 .. 0.14)
  for (const sx of [-0.88, -0.18]) {
    rackAndCab.addBeveledBox(0.07, 1.38, 0.07, 0.008, { pos: [sx, 0.74, -0.44] });
    rackAndCab.addBeveledBox(0.07, 0.78, 0.07, 0.008, { pos: [sx, 0.44, 0.44] });
    rackAndCab.addBox(0.05, 0.05, 0.96, { pos: [sx, 0.78, 0], rot: [0.58, 0, 0] });
    rackAndCab.addBeveledBox(0.06, 0.06, 1.18, 0.006, { pos: [sx, 1.14, 0], rot: [0.52, 0, 0] });
  }
  // Horizontal cross rails under PV modules + rear DC combiner junction box
  for (const [py, pz] of [[1.32, -0.32], [0.96, 0.32]]) {
    rackAndCab.addBeveledBox(1.22, 0.05, 0.05, 0.006, { pos: [-0.52, py, pz] });
  }
  rackAndCab.addBeveledBox(0.26, 0.22, 0.14, 0.012, { pos: [-0.52, 0.84, -0.36] });

  // Dual pitched monocrystalline PV modules with extruded aluminum perimeter frames
  const pvTilt = 0.52;
  for (const mx of [-0.84, -0.20]) {
    const frameSub = new MeshBuilder();
    frameSub.addBeveledBox(0.58, 0.042, 1.14, 0.006);
    for (let r = -2; r <= 2; r++) {
      frameSub.addBox(0.54, 0.01, 0.012, { pos: [0, 0.025, r * 0.21] });
    }
    for (let c = -1; c <= 1; c++) {
      frameSub.addBox(0.012, 0.01, 1.08, { pos: [c * 0.18, 0.025, 0] });
    }
    trim.mergeTransformed(frameSub, makeTransform({ pos: [mx, 1.20, 0], rot: [pvTilt, 0, 0] }));
    pvGlass.addBox(0.53, 0.014, 1.09, { pos: [mx, 1.218, 0.008], rot: [pvTilt, 0, 0] });
  }

  // String / central inverter cabinet mounted on right steel pedestal (x: 0.34 .. 0.98)
  rackAndCab.addBeveledBox(0.56, 0.14, 0.62, 0.014, { pos: [0.66, 0.17, 0] });
  for (const sx of [0.46, 0.86]) {
    rackAndCab.addBox(0.06, 0.36, 0.06, { pos: [sx, 0.38, 0] });
  }
  rackAndCab.addBeveledBox(0.64, 0.94, 0.44, 0.024, { pos: [0.66, 0.96, 0] });
  // Rear extruded heatsink fins on inverter
  for (let i = 0; i < 11; i++) {
    trim.addBeveledBox(0.016, 0.84, 0.10, 0.004, { pos: [0.40 + i * 0.052, 0.96, -0.27] });
  }
  // Front HMI recess bezel + DC isolator switch + twin DC/AC conduits
  trim.addBeveledBox(0.46, 0.62, 0.03, 0.008, { pos: [0.66, 1.02, 0.225] });
  trim.addCylinder(0.045, 0.045, 0.05, 16, { pos: [0.50, 0.60, 0.24], rot: [Math.PI / 2, 0, 0] });
  trim.addSweptTube(
    [[-0.38, 0.84, -0.28], [0.10, 0.76, -0.14], [0.34, 0.76, 0]],
    0.026,
    12
  );
  trim.addSweptTube(
    [[-0.38, 0.76, -0.28], [0.10, 0.66, -0.14], [0.34, 0.66, 0]],
    0.022,
    12
  );
  // Bottom & side cable glands (DC in, AC out, comm) + AC breaker disconnect box
  trim.addFlangeWithBolts(0.09, 0.035, 0.024, 4, { pos: [1.00, 0.86, 0], rot: [0, 0, -Math.PI / 2] }, 14);
  trim.addCylinder(0.03, 0.03, 0.12, 12, { pos: [1.02, 0.86, 0], rot: [0, 0, Math.PI / 2] });
  trim.addCylinder(0.024, 0.024, 0.12, 12, { pos: [0.66, 0.44, 0.06] });

  // PART_PowerFlow: glowing 3D sine-wave AC output indicator on inverter faceplate
  const wavePts = [];
  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const x = -0.16 + t * 0.32;
    const y = Math.sin(t * TAU) * 0.065;
    wavePts.push([x, y, 0]);
  }
  powerFlow.addSweptTube(wavePts, 0.018, 12, {}, true);

  // PART_MpptBar: glowing vertical MPPT power bar (height 0.32m) on inverter faceplate
  mpptBar.addBeveledBox(0.11, 0.32, 0.032, 0.006);

  return packGlb({
    materials: [
      MAT.cabinetGrey('RackingInverter'),
      MAT.pvSilicon('SolarCells'),
      MAT.stainless('AluminumFramesHeatsink'),
      MAT.accentGreen('AcSineWave'),
      MAT.accentCyan('MpptPowerBar'),
      MAT.ledGreen('GridSyncLed'),
    ],
    nodes: [
      { name: 'Assembly_RackInverter', builder: rackAndCab, materialIndex: 0 },
      { name: 'Assembly_PvPanels', builder: pvGlass, materialIndex: 1 },
      { name: 'Assembly_Trim', builder: trim, materialIndex: 2 },
      { name: 'PART_PowerFlow', builder: powerFlow, materialIndex: 3, translation: [0.68, 1.18, 0.255] },
      { name: 'PART_MpptBar', builder: mpptBar, materialIndex: 4, translation: [0.74, 0.86, 0.255] },
      { name: 'PART_GridLed', builder: gridLed, materialIndex: 5, translation: [0.66, 1.46, 0.12] },
      { name: 'PORT_dc_pv_in', translation: [-1.14, 1.04, 0] },
      { name: 'PORT_ac_grid_out', translation: [1.08, 0.86, 0] },
      { name: 'PORT_comm_bus', translation: [0.66, 0.36, 0.06] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 8. HVAC Chiller Unit (hvac-chiller)
// PART_CompressorRotor, PART_EvapFlow, PART_StatusLed
// PORT_chw_return, PORT_chw_supply, PORT_cw_in, PORT_cw_out
// ---------------------------------------------------------------------------
function buildHvacChiller() {
  const frameAndVessels = new MeshBuilder();
  const pipingAndFans = new MeshBuilder();
  const compressorRotor = new MeshBuilder();
  const evapFlow = new MeshBuilder();
  const statusLed = buildLedBeacon(0.052);

  // Heavy structural chiller skid resting on y = 0 (2.30m x 1.24m)
  frameAndVessels.addSkidBaseplate(2.30, 1.24, 0.14);

  // Insulated horizontal cylindrical evaporator barrel (+Z front) & condenser barrel (-Z rear)
  for (const [bz, r] of [[0.28, 0.24], [-0.28, 0.22]]) {
    frameAndVessels.addCylinder(r, r, 1.66, 16, { pos: [-0.08, 0.44, bz], rot: [0, 0, Math.PI / 2] });
    for (const sx of [-0.91, 0.75]) {
      frameAndVessels.addCylinder(r * 1.08, r * 1.08, 0.05, 14, { pos: [sx, 0.44, bz], rot: [0, 0, Math.PI / 2] });
      pipingAndFans.addBoltCircle(6, r * 0.98, 0.013, 0.08, { pos: [sx, 0.44, bz], rot: [0, 0, Math.PI / 2] });
    }
    for (const sx of [-0.58, 0.42]) {
      frameAndVessels.addBox(0.12, 0.26, r * 1.6, { pos: [sx, 0.27, bz] });
    }
  }

  // Structural corner posts & upper V-bank condenser housing frame
  for (const sx of [-0.98, 0.84]) {
    for (const sz of [-0.54, 0.54]) {
      frameAndVessels.addBox(0.08, 1.38, 0.08, { pos: [sx, 0.83, sz] });
    }
  }
  frameAndVessels.addBeveledBox(1.90, 0.10, 1.18, 0.014, { pos: [-0.07, 1.50, 0] });
  for (const sz of [-0.32, 0.32]) {
    const tilt = sz > 0 ? -0.34 : 0.34;
    frameAndVessels.addBox(1.66, 0.56, 0.06, { pos: [-0.08, 1.14, sz], rot: [tilt, 0, 0] });
  }

  // Twin bell-mouth top condenser fan shrouds + stationary top axial fan blades + wire guard rings
  for (const fx of [-0.52, 0.36]) {
    const shroudProf = [
      [0.36, 0], [0.42, 0], [0.42, 0.06], [0.38, 0.14], [0.39, 0.24], [0.35, 0.24], [0.34, 0.08], [0.36, 0],
    ];
    frameAndVessels.addLathe(shroudProf, 14, { pos: [fx, 1.54, 0] });
    pipingAndFans.addAxialFan(5, 0.08, 0.32, 0.40, { pos: [fx, 1.66, 0] });
    pipingAndFans.addTorus(0.32, 0.009, 14, 5, { pos: [fx, 1.77, 0] });
  }

  // Centrifugal compressor volute housing + end electrical control cabinet (+X)
  frameAndVessels.addCylinder(0.22, 0.22, 0.48, 14, { pos: [0.06, 0.90, 0], rot: [0, 0, Math.PI / 2] });
  frameAndVessels.addBeveledBox(0.36, 1.16, 0.92, 0.018, { pos: [0.96, 0.72, 0] });
  pipingAndFans.addBox(0.03, 0.36, 0.44, { pos: [1.145, 0.92, 0.14] });

  // CHW & CW flanged headers (4 process ports) + refrigerant suction/discharge elbows
  const portSpecs = [
    [-1.08, 0.44, 0.28, Math.PI / 2],
    [1.14, 0.44, 0.28, -Math.PI / 2],
    [-1.08, 0.44, -0.28, Math.PI / 2],
    [1.14, 0.44, -0.28, -Math.PI / 2],
  ];
  for (const [px, py, pz, rz] of portSpecs) {
    pipingAndFans.addCylinder(0.082, 0.082, 0.22, 12, { pos: [px * 0.96, py, pz], rot: [0, 0, Math.PI / 2] });
    pipingAndFans.addFlangeWithBolts(0.15, 0.07, 0.036, 6, { pos: [px, py, pz], rot: [0, 0, rz] }, 12);
  }
  pipingAndFans.addSweptTube(
    [[-0.28, 0.66, 0.28], [-0.28, 0.90, 0.22], [-0.14, 0.90, 0]],
    0.055,
    8
  );
  pipingAndFans.addSweptTube(
    [[0.30, 0.90, 0], [0.46, 0.90, -0.24], [0.46, 0.64, -0.28]],
    0.052,
    8
  );

  // PART_CompressorRotor: prominent 6-blade centrifugal compressor rotor pivoted on X-axis at [0.36, 0.90, 0]
  compressorRotor.addCurvedImpeller(6, 0.068, 0.20, 0.095);

  // PART_EvapFlow: centered vertically (height 0.18m) on front evaporator inspection sight bar
  evapFlow.addBeveledBox(0.84, 0.18, 0.04, 0.008);

  return packGlb({
    materials: [
      MAT.enamelBlue('ChillerFrameVessels'),
      MAT.stainless('PipingCondenserFans'),
      MAT.bronze('CompressorRotor'),
      MAT.accentCyan('EvaporatorFlowBar'),
      MAT.ledGreen('StatusLed'),
    ],
    nodes: [
      { name: 'Assembly_FrameVessels', builder: frameAndVessels, materialIndex: 0 },
      { name: 'Assembly_Piping', builder: pipingAndFans, materialIndex: 1 },
      { name: 'PART_CompressorRotor', builder: compressorRotor, materialIndex: 2, translation: [0.36, 0.90, 0] },
      { name: 'PART_EvapFlow', builder: evapFlow, materialIndex: 3, translation: [-0.08, 0.44, 0.54] },
      { name: 'PART_StatusLed', builder: statusLed, materialIndex: 4, translation: [0.96, 1.34, 0.34] },
      { name: 'PORT_chw_return', translation: [-1.18, 0.44, 0.28] },
      { name: 'PORT_chw_supply', translation: [1.18, 0.44, 0.28] },
      { name: 'PORT_cw_in', translation: [-1.18, 0.44, -0.28] },
      { name: 'PORT_cw_out', translation: [1.18, 0.44, -0.28] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 9. Process Transmitter Sensor (process-sensor)
// PART_ValueBar, PART_Probe, PART_HealthLed
// PORT_process_tap, PORT_analog_out
// ---------------------------------------------------------------------------
function buildProcessSensor() {
  const manifoldAndHead = new MeshBuilder();
  const glass = new MeshBuilder();
  const probe = new MeshBuilder();
  const valueBar = new MeshBuilder();
  const healthLed = buildLedBeacon(0.042);

  // Process pipe spool base saddle resting on y = 0
  manifoldAndHead.addSkidBaseplate(0.88, 0.58, 0.09);
  manifoldAndHead.addBeveledBox(0.28, 0.16, 0.24, 0.012, { pos: [0, 0.17, 0] });

  // Horizontal stainless inline process spool piece + dual bolted ANSI flanges
  manifoldAndHead.addCylinder(0.13, 0.13, 0.78, 22, { pos: [0, 0.36, 0], rot: [0, 0, Math.PI / 2] });
  manifoldAndHead.addFlangeWithBolts(0.24, 0.11, 0.046, 8, { pos: [-0.40, 0.36, 0], rot: [0, 0, Math.PI / 2] }, 18);
  manifoldAndHead.addFlangeWithBolts(0.24, 0.11, 0.046, 8, { pos: [0.40, 0.36, 0], rot: [0, 0, -Math.PI / 2] }, 18);

  // Instrument tap boss + 3-valve manifold block with dual T-handles
  manifoldAndHead.addCylinder(0.09, 0.11, 0.14, 16, { pos: [0, 0.54, 0] });
  manifoldAndHead.addBeveledBox(0.30, 0.16, 0.18, 0.012, { pos: [0, 0.70, 0] });
  for (const sx of [-1, 1]) {
    manifoldAndHead.addCylinder(0.022, 0.022, 0.12, 10, { pos: [sx * 0.21, 0.70, 0], rot: [0, 0, Math.PI / 2] });
    manifoldAndHead.addCylinder(0.018, 0.018, 0.16, 10, { pos: [sx * 0.27, 0.70, 0] });
  }
  manifoldAndHead.addCylinder(0.024, 0.024, 0.09, 10, { pos: [0, 0.70, 0.13], rot: [Math.PI / 2, 0, 0] });
  manifoldAndHead.addCylinder(0.048, 0.048, 0.025, 14, { pos: [0, 0.70, 0.18], rot: [Math.PI / 2, 0, 0] });

  // Finned stainless thermal dissipation neck (lathed with 6 cooling discs)
  const neckProf = [[0.045, 0]];
  for (let i = 0; i < 6; i++) {
    const y0 = 0.02 + i * 0.045;
    neckProf.push([0.045, y0], [0.095, y0 + 0.008], [0.095, y0 + 0.022], [0.045, y0 + 0.030]);
  }
  neckProf.push([0.055, 0.30]);
  manifoldAndHead.addLathe(neckProf, 20, { pos: [0, 0.78, 0] });

  // Explosion-proof die-cast dual-compartment transmitter head (lathed cylinder along Z + top lugs)
  const headProf = [
    [0, -0.22], [0.16, -0.22], [0.21, -0.18], [0.21, -0.13], [0.23, -0.12], [0.23, -0.07],
    [0.20, -0.06], [0.20, 0.14], [0.23, 0.15], [0.23, 0.22], [0.18, 0.22], [0.18, 0.18], [0, 0.18],
  ];
  manifoldAndHead.addLathe(headProf, 26, { pos: [0, 1.32, 0], rot: [Math.PI / 2, 0, 0] });
  // Knurled grip lugs around front bezel cap
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    manifoldAndHead.addBox(0.024, 0.024, 0.065, {
      pos: [Math.cos(a) * 0.232, 1.32 + Math.sin(a) * 0.232, 0.185],
      rot: [0, 0, a],
    });
  }
  manifoldAndHead.addCylinder(0.048, 0.054, 0.18, 14, { pos: [0.29, 1.32, -0.02], rot: [0, 0, Math.PI / 2] });
  manifoldAndHead.addHexBolt(0.064, 0.05, { pos: [0.36, 1.32, -0.02], rot: [0, 0, Math.PI / 2] });
  manifoldAndHead.addHexBolt(0.052, 0.08, { pos: [-0.24, 1.32, -0.02], rot: [0, 0, Math.PI / 2] });

  // Recessed glass display pane
  glass.addCylinder(0.165, 0.165, 0.016, 22, { pos: [0, 1.32, 0.215], rot: [Math.PI / 2, 0, 0] });

  // PART_Probe: sensing thermowell/pressure stem collar extending between manifold and pipe tap
  probe.addCylinder(0.058, 0.044, 0.36, 18);
  probe.addTorus(0.072, 0.016, 16, 8, { pos: [0, 0.09, 0] });
  probe.addTorus(0.072, 0.016, 16, 8, { pos: [0, -0.09, 0] });

  // PART_ValueBar: illuminated vertical bar inside transmitter window (height 0.22m)
  valueBar.addBeveledBox(0.14, 0.22, 0.028, 0.006);

  return packGlb({
    materials: [
      MAT.enamelBlue('TransmitterHousing'),
      MAT.glass('DisplayGlass'),
      MAT.stainless('SensingProbe'),
      MAT.accentCyan('MeasuredValueBar'),
      MAT.ledGreen('HealthLed'),
    ],
    nodes: [
      { name: 'Assembly_ManifoldHead', builder: manifoldAndHead, materialIndex: 0 },
      { name: 'Assembly_Glass', builder: glass, materialIndex: 1 },
      { name: 'PART_Probe', builder: probe, materialIndex: 2, translation: [0, 0.56, 0.08] },
      { name: 'PART_ValueBar', builder: valueBar, materialIndex: 3, translation: [0, 1.32, 0.195] },
      { name: 'PART_HealthLed', builder: healthLed, materialIndex: 4, translation: [0, 1.56, 0.06] },
      { name: 'PORT_process_tap', translation: [0, 0.36, 0] },
      { name: 'PORT_analog_out', translation: [0.42, 1.32, -0.02] },
    ],
  });
}

// ---------------------------------------------------------------------------
// 10. Power Quality Meter Panel (meter-panel)
// PART_Needle, PART_LoadArc, PART_StatusLed
// PORT_ct_input, PORT_vt_input, PORT_rs485_out
// ---------------------------------------------------------------------------
function buildMeterPanel() {
  const enclosure = new MeshBuilder();
  const bezelAndTrim = new MeshBuilder();
  const needle = new MeshBuilder();
  const loadArc = new MeshBuilder();
  const statusLed = buildLedBeacon(0.044);

  // Pedestal floor baseplate resting on y = 0 + bolted anchor flange + column
  enclosure.addSkidBaseplate(0.86, 0.66, 0.09);
  enclosure.addBeveledBox(0.26, 0.72, 0.24, 0.016, { pos: [0, 0.45, -0.06] });

  // NEMA-4X angled/upright industrial meter enclosure (y: 0.78..1.84)
  enclosure.addBeveledBox(1.04, 1.06, 0.46, 0.028, { pos: [0, 1.31, 0] });
  // Hinged front door frame with perimeter gasket channel
  enclosure.addBeveledBox(0.94, 0.96, 0.05, 0.016, { pos: [0, 1.31, 0.245] });
  // Rear heat dissipation fins (8 vertical ribs)
  for (let i = 0; i < 8; i++) {
    enclosure.addBeveledBox(0.02, 0.86, 0.07, 0.004, { pos: [-0.35 + i * 0.10, 1.31, -0.26] });
  }
  // Side quarter-turn latches & hinges
  for (const hy of [1.02, 1.60]) {
    bezelAndTrim.addCylinder(0.024, 0.024, 0.09, 12, { pos: [-0.50, hy, 0.24] });
    bezelAndTrim.addBeveledBox(0.055, 0.09, 0.045, 0.006, { pos: [0.49, hy, 0.25] });
  }

  // Machined circular analog dial bezel + recessed face plate + 11 3D radial tick marks
  bezelAndTrim.addHollowCylinder(0.36, 0.30, 0.065, 36, { pos: [0, 1.40, 0.28], rot: [Math.PI / 2, 0, 0] }, 0.012);
  enclosure.addCylinder(0.30, 0.30, 0.02, 32, { pos: [0, 1.40, 0.268], rot: [Math.PI / 2, 0, 0] });
  for (let i = 0; i <= 10; i++) {
    const a = Math.PI * 1.25 - (i / 10) * (Math.PI * 1.5);
    const isMajor = i % 2 === 0;
    const len = isMajor ? 0.052 : 0.032;
    const r = 0.255;
    bezelAndTrim.addBeveledBox(len, isMajor ? 0.016 : 0.010, 0.016, 0.003, {
      pos: [Math.cos(a) * r, 1.40 + Math.sin(a) * r, 0.285],
      rot: [0, 0, a],
    });
  }

  // Lower digital LCD readout frame + 4 function buttons
  bezelAndTrim.addBeveledBox(0.62, 0.15, 0.032, 0.008, { pos: [0, 0.96, 0.28] });
  for (let i = 0; i < 4; i++) {
    bezelAndTrim.addCylinder(0.024, 0.024, 0.028, 14, {
      pos: [-0.21 + i * 0.14, 0.85, 0.285],
      rot: [Math.PI / 2, 0, 0],
    });
  }

  // Bottom CT, VT, and RS-485 industrial cable glands with hex locknuts
  for (const gx of [-0.26, 0, 0.26]) {
    bezelAndTrim.addCylinder(0.036, 0.036, 0.14, 16, { pos: [gx, 0.73, 0.08] });
    bezelAndTrim.addCylinder(0.048, 0.048, 0.035, 6, { pos: [gx, 0.76, 0.08] });
  }

  // PART_Needle: pivoted cleanly at analog dial hub [0, 1.40, 0.305] (rotates on Z axis!)
  needle.addCylinder(0.046, 0.052, 0.038, 20, { rot: [Math.PI / 2, 0, 0] });
  needle.addBeveledBox(0.024, 0.24, 0.016, 0.004, { pos: [0, 0.10, 0.012] });
  needle.addBeveledBox(0.036, 0.075, 0.018, 0.004, { pos: [0, -0.04, 0.012] });

  // PART_LoadArc: glowing segmented curved arc inside dial face (height ~0.34m)
  loadArc.addTorus(0.21, 0.022, 28, 12, { rot: [Math.PI / 2, 0, -Math.PI * 0.25] }, Math.PI * 1.25);

  return packGlb({
    materials: [
      MAT.cabinetGrey('MeterEnclosure'),
      MAT.stainless('BezelTicksGlands'),
      MAT.needleWhite('AnalogNeedle'),
      MAT.accentCyan('LoadArc'),
      MAT.ledGreen('MeterSyncLed'),
    ],
    nodes: [
      { name: 'Assembly_Enclosure', builder: enclosure, materialIndex: 0 },
      { name: 'Assembly_BezelTrim', builder: bezelAndTrim, materialIndex: 1 },
      { name: 'PART_Needle', builder: needle, materialIndex: 2, translation: [0, 1.40, 0.305] },
      { name: 'PART_LoadArc', builder: loadArc, materialIndex: 3, translation: [0, 1.40, 0.292] },
      { name: 'PART_StatusLed', builder: statusLed, materialIndex: 4, translation: [0.35, 1.70, 0.29] },
      { name: 'PORT_ct_input', translation: [-0.26, 0.66, 0.08] },
      { name: 'PORT_vt_input', translation: [0, 0.66, 0.08] },
      { name: 'PORT_rs485_out', translation: [0.26, 0.66, 0.08] },
    ],
  });
}

// ---------------------------------------------------------------------------
// Registry & Public Exports
// ---------------------------------------------------------------------------

const STARTER_BUILDERS = Object.freeze({
  'centrifugal-pump': buildCentrifugalPump,
  'storage-tank': buildStorageTank,
  'control-valve': buildControlValve,
  'vfd-motor': buildVfdMotor,
  'switchgear-breaker': buildSwitchgearBreaker,
  'transformer-unit': buildTransformerUnit,
  'solar-inverter': buildSolarInverter,
  'hvac-chiller': buildHvacChiller,
  'process-sensor': buildProcessSensor,
  'meter-panel': buildMeterPanel,
});

/**
 * List all starter component slugs that have dedicated CAD GLB generators.
 *
 * @returns {string[]}
 */
export function listGeneratedGlbSlugs() {
  return Object.keys(STARTER_BUILDERS);
}

/**
 * Generate a realistic, lightweight (120–195 KB) glTF 2.0 binary (.glb) model
 * for a starter SCADA component slug.
 *
 * @param {string} slug
 * @returns {Buffer | Uint8Array | null}
 */
export function generateStarterGlb(slug) {
  const key = String(slug || '').trim().toLowerCase();
  const builder = STARTER_BUILDERS[key];
  if (typeof builder !== 'function') {
    return null;
  }
  return builder();
}
