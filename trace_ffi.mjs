// Turn an uploaded image into one closed outline and a Fourier drawing of it.
// A light blur, then a threshold for ink or edges for a photograph. The largest
// outer contour is kept pixel by pixel and resampled by arc length.

const MAX_SIDE = 480;
const SPAN = 400;
// One sample per step of the series. A few hundred terms is enough to recognize
// a shape; 1024 leaves room for the slider to keep more.
const SAMPLES = 1024;
// The editor stores a shorter polyline. The series uses every sample above.
const DRAW_LINES = 128;
// One full turn, in tenths of a second. Independent of how many samples.
const DURATION = 160;
const CANNY_LOW = 50;
const CANNY_HIGH = 150;

const NEIGHBORS = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

// Open a file picker and, once an image is chosen, pass the generated drawing
// name and source to onTraced. Cancelling the picker does nothing.
export function chooseAndTrace(onTraced, onError) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.addEventListener("change", () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => onError("That image could not be read.");
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        try {
          onTraced(drawingName(file.name), traceImage(img));
        } catch (error) {
          onError(
            error instanceof Error ? error.message : "That image could not be traced.",
          );
        }
      };
      img.onerror = () => onError("That file is not an image the browser can open.");
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
  input.click();
}

export function traceImage(img) {
  const points = outlineOf(img);
  if (points.length < 8) {
    throw new Error(
      "No outline stood out in that image. Try a picture with a clear subject on a plain background.",
    );
  }
  return sourceFor(points);
}

function drawingName(filename) {
  const base = String(filename || "")
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim();
  return (base || "traced image").slice(0, 48);
}

function outlineOf(img) {
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  if (!srcW || !srcH) throw new Error("That image has no pixels to trace.");
  const scale = MAX_SIDE / Math.max(srcW, srcH);
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  let gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const o = i * 4;
    gray[i] = 0.299 * pixels[o] + 0.587 * pixels[o + 1] + 0.114 * pixels[o + 2];
  }
  gray = gaussianBlur(gray, w, h);
  const contour = bestContour(gray, w, h);
  const sampled = resample(contour, SAMPLES);
  if (sampled.length < 8) {
    throw new Error(
      "No outline stood out in that image. Try a picture with a clear subject on a plain background.",
    );
  }
  return toWorld(sampled);
}

// Ink and flat shapes are thresholded. A photograph, which is full of midtones,
// is edged instead. If the edges do not enclose anything, the threshold is used.
function bestContour(gray, w, h) {
  const ink = largestOuterContour(thresholdMask(gray, w, h), w, h);
  if (mostlyInk(gray)) return ink;
  const edged = largestOuterContour(canny(gray, w, h), w, h);
  const minArea = w * h * 0.02;
  if (contourArea(edged) >= minArea) return edged;
  if (contourArea(ink) > contourArea(edged)) return ink;
  return edged.length >= ink.length ? edged : ink;
}

// A stroke shorter than this, in world units, is a click rather than a drawing.
export const MIN_STROKE = 12;

function sourceFor(points) {
  return fourierSource(
    points,
    `// Fourier outline of an uploaded picture.
// Turning circles add up to this contour. The Circles slider runs from 10
// circles to 256.
// Delete the fourier-points line to draw the lines below instead of the circles.`,
  );
}

// One mouse stroke, already in world coordinates. The series closes it by
// returning to the first point. Too short a stroke yields an empty string.
export function strokeSource(points) {
  if (!points || points.length < 2) return "";
  const raw = points.map((p) => [p.x, p.y]);
  let total = 0;
  for (let i = 1; i < raw.length; i++) {
    total += Math.hypot(raw[i][0] - raw[i - 1][0], raw[i][1] - raw[i - 1][1]);
  }
  if (total < MIN_STROKE) return "";
  const sampled = resample(raw, SAMPLES);
  if (sampled.length < 8) return "";
  return fourierSource(
    sampled.map(([x, y]) => ({ x, y })),
    `// Fourier outline of one stroke drawn on the canvas.
// Only this stroke is kept. Drawing again replaces it. The end of the stroke
// returns to the start so the series has one closed curve. The Circles slider
// runs from 10 circles to 256.
// Delete the fourier-points line to draw the lines below instead of the circles.`,
  );
}

function fourierSource(points, header) {
  const coords = points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(";");
  const stride = Math.max(1, Math.round(points.length / DRAW_LINES));
  const kept = [];
  for (let i = 0; i < points.length; i += stride) kept.push(points[i]);
  const lines = kept.map((p, i) => {
    const q = kept[(i + 1) % kept.length];
    const start = Math.round((i * DURATION) / kept.length);
    const end = Math.max(start + 1, Math.round(((i + 1) * DURATION) / kept.length));
    return `    Path(Line(Point(${Math.round(p.x)}, ${Math.round(p.y)}), Point(${Math.round(q.x)}, ${Math.round(q.y)})), ${start}, ${end}, 2),`;
  });
  return `${header}
// fourier-duration: ${DURATION}
// fourier-points: ${coords}
fn draw(shape_slider: Int) -> List(Path) {
  [
${lines.join("\n")}
  ]
}
`;
}

// Image y and the canvas y both point downward, so the outline is not flipped.
function toWorld(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const size = Math.max(maxX - minX, maxY - minY) || 1;
  const scale = SPAN / size;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return points.map(([x, y]) => ({ x: (x - cx) * scale, y: (y - cy) * scale }));
}

function gaussianBlur(src, w, h) {
  const radius = 2;
  const sigma = 1.1;
  const kernel = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const weight = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel.push(weight);
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const tmp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        acc += src[y * w + clampIndex(x + k, w)] * kernel[k + radius];
      }
      tmp[y * w + x] = acc;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let k = -radius; k <= radius; k++) {
        acc += tmp[clampIndex(y + k, h) * w + x] * kernel[k + radius];
      }
      dst[y * w + x] = acc;
    }
  }
  return dst;
}

function clampIndex(i, n) {
  return i < 0 ? 0 : i >= n ? n - 1 : i;
}

function mostlyInk(gray) {
  let extreme = 0;
  for (let i = 0; i < gray.length; i++) {
    if (gray[i] <= 40 || gray[i] >= 215) extreme++;
  }
  return extreme / gray.length >= 0.8;
}

function thresholdMask(gray, w, h) {
  const level = otsu(gray);
  const darkBackground = borderIsDark(gray, w, h, level);
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    const dark = gray[i] <= level;
    mask[i] = darkBackground ? (dark ? 0 : 1) : dark ? 1 : 0;
  }
  return mask;
}

function otsu(gray) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < gray.length; i++) hist[Math.max(0, Math.min(255, gray[i] | 0))]++;
  const total = gray.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let max = -1;
  let threshold = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const diff = sumB / wB - (sum - sumB) / wF;
    const between = wB * wF * diff * diff;
    if (between > max) {
      max = between;
      threshold = t;
    }
  }
  return threshold;
}

function borderIsDark(gray, w, h, level) {
  let dark = 0;
  let seen = 0;
  const look = (i) => {
    seen++;
    if (gray[i] <= level) dark++;
  };
  for (let x = 0; x < w; x++) {
    look(x);
    look((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    look(y * w);
    look(y * w + w - 1);
  }
  return dark * 2 > seen;
}

// Gradient magnitude, thinned to the ridge, then kept where a strong edge
// touches a weaker one. Thresholds match a 3x3 Sobel on 0..255 gray.
function canny(gray, w, h) {
  const mag = new Float32Array(gray.length);
  const dir = new Uint8Array(gray.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const tl = gray[i - w - 1];
      const tc = gray[i - w];
      const tr = gray[i - w + 1];
      const ml = gray[i - 1];
      const mr = gray[i + 1];
      const bl = gray[i + w - 1];
      const bc = gray[i + w];
      const br = gray[i + w + 1];
      const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
      const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
      mag[i] = Math.hypot(gx, gy);
      let angle = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (angle < 0) angle += 180;
      if (angle < 22.5 || angle >= 157.5) dir[i] = 0;
      else if (angle < 67.5) dir[i] = 1;
      else if (angle < 112.5) dir[i] = 2;
      else dir[i] = 3;
    }
  }
  const offset = [
    [1, 0],
    [1, -1],
    [0, 1],
    [1, 1],
  ];
  const thin = new Float32Array(gray.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const [dx, dy] = offset[dir[i]];
      if (mag[i] >= mag[(y + dy) * w + (x + dx)] && mag[i] >= mag[(y - dy) * w + (x - dx)]) {
        thin[i] = mag[i];
      }
    }
  }
  const edge = new Uint8Array(gray.length);
  const stack = [];
  for (let i = 0; i < thin.length; i++) {
    if (thin[i] >= CANNY_HIGH) {
      edge[i] = 2;
      stack.push(i);
    } else if (thin[i] >= CANNY_LOW) edge[i] = 1;
  }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    const y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (edge[j] === 1) {
          edge[j] = 2;
          stack.push(j);
        }
      }
    }
  }
  for (let i = 0; i < edge.length; i++) edge[i] = edge[i] === 2 ? 1 : 0;
  return edge;
}

// Every outer boundary, then the one that encloses the most area. A long thin
// stroke around a large shape beats a small solid blob with more ink pixels.
function largestOuterContour(mask, w, h) {
  const started = new Uint8Array(mask.length);
  let best = [];
  let bestArea = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i] || started[i]) continue;
      if (y > 0 && mask[i - w]) continue;
      const contour = traceFrom(mask, w, h, x, y);
      for (const [cx, cy] of contour) started[cy * w + cx] = 1;
      const area = contourArea(contour);
      if (area > bestArea) {
        bestArea = area;
        best = contour;
      }
    }
  }
  return best;
}

function contourArea(points) {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    area += x1 * y2 - x2 * y1;
  }
  return Math.abs(area) / 2;
}

// Outer boundary of one region, walked from a pixel whose upper neighbor is
// outside the region. Every boundary pixel is kept.
function traceFrom(mask, w, h, sx, sy) {
  const contour = [[sx, sy]];
  let x = sx;
  let y = sy;
  let px = sx - 1;
  let py = sy;
  const limit = w * h * 4;
  for (let step = 0; step < limit; step++) {
    let from = 0;
    for (let i = 0; i < 8; i++) {
      if (x + NEIGHBORS[i][0] === px && y + NEIGHBORS[i][1] === py) from = i;
    }
    let found = false;
    for (let i = 1; i <= 8; i++) {
      const dir = NEIGHBORS[(from + i) % 8];
      const nx = x + dir[0];
      const ny = y + dir[1];
      if (nx === sx && ny === sy && contour.length > 2) return contour;
      if (nx >= 0 && ny >= 0 && nx < w && ny < h && mask[ny * w + nx]) {
        contour.push([nx, ny]);
        px = x;
        py = y;
        x = nx;
        y = ny;
        found = true;
        break;
      }
    }
    if (!found) return contour;
  }
  return contour;
}

// Equal arc length, including the segment that closes the loop. The series
// treats the list as periodic, so that closing segment has to be part of the
// length. Spacing by index would give pixel clusters extra weight.
function resample(points, count) {
  if (points.length < 2) return [];
  const seg = [];
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    seg.push(d);
    total += d;
  }
  if (total < 1) return [];
  const out = [];
  const step = total / count;
  let acc = 0;
  let si = 0;
  for (let k = 0; k < count; k++) {
    const target = k * step;
    while (si < seg.length - 1 && acc + seg[si] < target) {
      acc += seg[si];
      si++;
    }
    const length = seg[si] || 1;
    const f = length === 0 ? 0 : (target - acc) / length;
    const a = points[si];
    const b = points[(si + 1) % points.length];
    out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
  }
  return out;
}
