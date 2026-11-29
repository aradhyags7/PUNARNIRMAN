import { projectLonLatToMeters, type BuildingBoundsMeters, type BuildingFeature } from './buildingGeometry';

export interface AoGridSpec {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  spanX: number;
  spanZ: number;
  width: number;
  height: number;
  metersPerPx: number;
}

export interface BakedGroundAo {
  spec: AoGridSpec;
  mask: Float32Array;
  rgba: Uint8Array;
}

interface ProjectedFootprint {
  blockId: string;
  rings: Array<Array<{ x: number; z: number }>>;
  minZ: number;
  maxZ: number;
}

export function computeAoGridSpec(
  bounds: BuildingBoundsMeters,
  marginM = 16,
  targetMetersPerPx = 1.0,
  maxDimPx = 4096,
): AoGridSpec {
  const minX = bounds.minX - marginM;
  const maxX = bounds.maxX + marginM;
  const minZ = bounds.minZ - marginM;
  const maxZ = bounds.maxZ + marginM;
  const spanX = Math.max(8, maxX - minX);
  const spanZ = Math.max(8, maxZ - minZ);
  const longSide = Math.max(spanX, spanZ);
  const metersPerPx = Math.max(targetMetersPerPx, longSide / Math.max(16, maxDimPx));
  const width = Math.min(maxDimPx, Math.max(8, Math.ceil(spanX / metersPerPx)));
  const height = Math.min(maxDimPx, Math.max(8, Math.ceil(spanZ / metersPerPx)));
  return { minX, maxX, minZ, maxZ, spanX, spanZ, width, height, metersPerPx };
}

function projectFootprintRings(
  features: readonly BuildingFeature[],
  centroid: [number, number],
): ProjectedFootprint[] {
  const projected: ProjectedFootprint[] = [];
  for (const feature of features) {
    const geom = feature.geometry as { type?: unknown; coordinates?: unknown } | null;
    if (!geom) continue;
    const polys =
      geom.type === 'Polygon' && Array.isArray(geom.coordinates)
        ? [geom.coordinates as number[][][]]
        : geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)
          ? (geom.coordinates as number[][][][])
          : [];
    const blockId = String(feature.properties?.block_id ?? '__unassigned__');

    for (const poly of polys) {
      const rings: Array<Array<{ x: number; z: number }>> = [];
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const rawRing of poly) {
        if (!Array.isArray(rawRing) || rawRing.length < 3) continue;
        const ring: Array<{ x: number; z: number }> = [];
        for (const coord of rawRing) {
          if (!Array.isArray(coord) || coord.length < 2) continue;
          const pt = projectLonLatToMeters(coord[0], coord[1], centroid);
          const z = -pt.y;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
          ring.push({ x: pt.x, z });
        }
        if (ring.length >= 3) rings.push(ring);
      }
      if (rings.length > 0 && Number.isFinite(minZ)) {
        projected.push({ blockId, rings, minZ, maxZ });
      }
    }
  }
  return projected;
}

function rasterizeFootprintRings(
  footprint: ProjectedFootprint,
  spec: AoGridSpec,
  occupancy: Float32Array,
  crossingsScratch: number[],
): void {
  const { minX, maxZ, spanX, spanZ, width, height } = spec;
  const rStart = Math.max(0, Math.floor(((maxZ - footprint.maxZ) / spanZ) * height));
  const rEnd = Math.min(height - 1, Math.ceil(((maxZ - footprint.minZ) / spanZ) * height));

  for (let row = rStart; row <= rEnd; row += 1) {
    // flipY=false DataTexture convention: row 0 corresponds to uv.y=0 (z=maxZ)
    const zSample = maxZ - ((row + 0.5) / height) * spanZ;
    crossingsScratch.length = 0;

    for (const ring of footprint.rings) {
      const n = ring.length;
      for (let i = 0; i < n; i += 1) {
        const a = ring[i];
        const b = ring[(i + 1) % n];
        if ((a.z <= zSample && b.z > zSample) || (b.z <= zSample && a.z > zSample)) {
          const t = (zSample - a.z) / (b.z - a.z);
          crossingsScratch.push(a.x + t * (b.x - a.x));
        }
      }
    }

    if (crossingsScratch.length < 2) continue;
    crossingsScratch.sort((a, b) => a - b);

    const rowOffset = row * width;
    for (let k = 0; k + 1 < crossingsScratch.length; k += 2) {
      const xLeft = crossingsScratch[k];
      const xRight = crossingsScratch[k + 1];
      const cStart = Math.max(0, Math.ceil(((xLeft - minX) / spanX) * width - 0.5));
      const cEnd = Math.min(width - 1, Math.floor(((xRight - minX) / spanX) * width - 0.5));
      for (let col = cStart; col <= cEnd; col += 1) {
        occupancy[rowOffset + col] = 1.0;
      }
    }
  }
}

function buildGaussianKernel(radiusM: number, metersPerPx: number): Float32Array {
  const radiusPx = Math.max(1, Math.ceil(radiusM / Math.max(0.1, metersPerPx)));
  const sigma = Math.max(0.75, radiusM / (2.0 * Math.max(0.1, metersPerPx)));
  const kernel = new Float32Array(radiusPx * 2 + 1);
  let sum = 0;
  for (let i = -radiusPx; i <= radiusPx; i += 1) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radiusPx] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i += 1) {
    kernel[i] /= sum;
  }
  return kernel;
}

export function bakeGroundAoMap(
  features: readonly BuildingFeature[],
  centroid: [number, number],
  bounds: BuildingBoundsMeters,
  options?: {
    radiusM?: number;
    strength?: number;
    maxDimPx?: number;
    clearedBlocks?: ReadonlySet<string>;
  },
): BakedGroundAo {
  const radiusM = options?.radiusM ?? 4.0;
  const strength = Math.min(1, Math.max(0, options?.strength ?? 0.48));
  const maxDimPx = options?.maxDimPx ?? 4096;
  const cleared = options?.clearedBlocks;

  const spec = computeAoGridSpec(bounds, Math.max(12, radiusM * 3), 1.0, maxDimPx);
  const totalPixels = spec.width * spec.height;
  const occupancy = new Float32Array(totalPixels);
  const scratch = new Float32Array(totalPixels);
  const rgba = new Uint8Array(totalPixels * 4);

  const projected = projectFootprintRings(features, centroid);
  const crossings: number[] = [];
  let activeCount = 0;
  for (const fp of projected) {
    if (cleared && cleared.has(fp.blockId)) continue;
    rasterizeFootprintRings(fp, spec, occupancy, crossings);
    activeCount += 1;
  }

  if (activeCount === 0) {
    return { spec, mask: occupancy, rgba };
  }

  const kernel = buildGaussianKernel(radiusM, spec.metersPerPx);
  const kRadius = (kernel.length - 1) >> 1;
  const { width, height } = spec;

  // Horizontal pass: occupancy -> scratch
  for (let row = 0; row < height; row += 1) {
    const rowBase = row * width;
    for (let col = 0; col < width; col += 1) {
      let acc = 0;
      const cMin = col - kRadius;
      const cMax = col + kRadius;
      if (cMin >= 0 && cMax < width) {
        for (let k = 0; k < kernel.length; k += 1) {
          acc += occupancy[rowBase + cMin + k] * kernel[k];
        }
      } else {
        for (let k = -kRadius; k <= kRadius; k += 1) {
          const sampleCol = Math.min(width - 1, Math.max(0, col + k));
          acc += occupancy[rowBase + sampleCol] * kernel[k + kRadius];
        }
      }
      scratch[rowBase + col] = acc;
    }
  }

  // Vertical pass: scratch -> occupancy (reused as final normalized 0..1 mask) & RGBA darkness
  for (let row = 0; row < height; row += 1) {
    const rowBase = row * width;
    for (let col = 0; col < width; col += 1) {
      let acc = 0;
      const rMin = row - kRadius;
      const rMax = row + kRadius;
      if (rMin >= 0 && rMax < height) {
        for (let k = 0; k < kernel.length; k += 1) {
          acc += scratch[(rMin + k) * width + col] * kernel[k];
        }
      } else {
        for (let k = -kRadius; k <= kRadius; k += 1) {
          const sampleRow = Math.min(height - 1, Math.max(0, row + k));
          acc += scratch[sampleRow * width + col] * kernel[k + kRadius];
        }
      }
      const clamped = Math.min(1, Math.max(0, acc));
      const idx = rowBase + col;
      occupancy[idx] = clamped;
      const alpha = Math.round(clamped * strength * 255);
      // RGBA black darkening overlay (rgb=0, alpha=darkness)
      rgba[idx * 4 + 3] = alpha;
    }
  }

  return { spec, mask: occupancy, rgba };
}
