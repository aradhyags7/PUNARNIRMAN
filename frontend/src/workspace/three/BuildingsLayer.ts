import {
  ACESFilmicToneMapping, type BufferGeometry, ClampToEdgeWrapping, Color, DataTexture,
  DirectionalLight, FogExp2, Group, HemisphereLight, InstancedMesh, LinearFilter, Matrix4, Mesh,
  MeshBasicMaterial, MeshDepthMaterial, MeshStandardMaterial, NoToneMapping, PCFShadowMap,
  PerspectiveCamera, PlaneGeometry, Quaternion, Euler, RGBADepthPacking, RGBAFormat, Scene,
  ShadowMaterial, SRGBColorSpace, Vector3, WebGLRenderer,
} from 'three';
import {
  MercatorCoordinate, type CustomLayerInterface, type CustomRenderMethodInput, type Map as MapInstance,
} from 'maplibre-gl';
import type { SceneMode, TwinCatalog } from '../twinModel';
import {
  applyGeometryColorPalette, buildBuildingGeometries, buildMergedBuildingGeometry,
  projectLonLatToMeters, type BuildingBoundsMeters, type BuildingFeature, type BuildingGeometryStats,
} from './buildingGeometry';
import {
  DEFAULT_SHADOW_MAP_SIZE, DEFAULT_SUN_TIME_HOURS, DEFAULT_THREE_LAYER_TOGGLES,
  ENABLE_SHADOWS_DEFAULT, FOG_COLORS, getExplicitQualityParam,
  GROUND_AO_MAX_DIM_PX, GROUND_AO_RADIUS_M, GROUND_AO_STRENGTH,
  isLowQualityRequested, PROP_CULL_DISTANCE_M, SHADOW_OPACITY,
  SUN_AZIMUTH_DEG, SUN_ELEVATION_DEG, TONE_MAPPING_EXPOSURE,
  TOWER_EMISSIVE_WINDOW_GLOW, TOWER_FLOOR_HEIGHT_M, type ThreeLayerToggles,
} from './config';
import { evaluateAutoQualityStep, type QualityTier } from './autoQuality';
import { computeMumbaiSolarPosition } from './solar';
export { FOG_COLORS };

export interface BuildingsLayerCallbacks {
  onReady?: (stats: { compileMs: number }) => void;
  onAutoQuality?: (tier: QualityTier, message: string) => void;
  onRuntimeError?: (error: unknown) => void;
  initialToggles?: Partial<ThreeLayerToggles>;
  initialSunHours?: number;
}
import { applyFacadeShader, type FacadeShaderUniforms } from './facadeShader';
import { applyGlazingShader, type GlazingShaderUniforms } from './glazingShader';
import { bakeGroundAoMap } from './groundAo';
import { buildRoadRibbonsGeometry, type RoadFeature } from './roadRibbons';
import { createPropGeometries, generateRoofProps, type PropKind } from './roofProps';
import {
  buildTowerGeometry, computeTowerRevealState, type BuiltTowerResult,
  type ProposedTowerFeature, type RoadSegmentXZ, type TowerRevealState,
} from './towerGeometry';
import {
  applyClearedGroundShader, applyUncoveredGroundShader, buildBlockGroundMeshes,
  updateClearedGroundTowers, type BlockFeature, type BuiltBlockPolygon,
  type ClearedGroundUniforms, type UncoveredGroundUniforms,
} from './blockGround';
import {
  createLandscapeGeometries, generateBlockLandscaping, type LandscapeKind,
} from './landscaping';
import type { OBB, Point2D } from './buildingGeometry';

const MODE_BASE_COLORS: Record<SceneMode, string> = {
  massing: '#e2dcd0',
  satellite: '#f4f1eb',
  construction: '#e3e4df',
};

const ROAD_MODE_COLORS: Record<SceneMode, string> = {
  massing: '#eae7df',
  satellite: '#e0e4e8',
  construction: '#eef0f2',
};

const SELECTED_COLOR = '#f1c177';
const TOWER_SELECTED_COLOR = '#f5d58d';
const TOWER_BLOCK_SELECTED_COLOR = '#f3e5bc';
const TOWER_MASSING_COLOR = '#d8d5cc';
const TOWER_CONCRETE_COLOR = '#f5f2eb';
const TOWER_ACTIVE_ACCENT_COLOR = '#f2e4ce';
const CLEARED_GROUND_COLOR = '#e8e4da';
const UNCOVERED_GROUND_COLOR = '#dbd4c6';

interface BlockGroundEntry {
  polygon: BuiltBlockPolygon;
  clearedMesh: Mesh;
  clearedMaterial: MeshStandardMaterial;
  clearedUniforms: ClearedGroundUniforms;
  uncoveredMesh: Mesh;
  uncoveredMaterial: MeshStandardMaterial;
  uncoveredUniforms: UncoveredGroundUniforms;
  landscapeGroup: Group;
  landscapeMeshes: InstancedMesh[];
}
const DEFAULT_SHADOW_BIAS = -0.00045;
const DEFAULT_SHADOW_NORMAL_BIAS = 0.035;
const MOVE_FRUSTUM_THROTTLE_MS = 120;
const SHADOW_PROGRESS_THROTTLE_MS = 100;

interface TowerEntry {
  built: BuiltTowerResult;
  mesh: Mesh;
  frameMesh: Mesh;
  material: MeshStandardMaterial;
  depthMaterial: MeshDepthMaterial;
  uniforms: GlazingShaderUniforms;
  progress01: number;
  reveal: TowerRevealState;
}

interface BlockEntry {
  mesh: Mesh;
  material: MeshStandardMaterial;
  facadeUniforms: FacadeShaderUniforms;
  propGroup: Group;
  propMaterial: MeshStandardMaterial;
  propMeshes: InstancedMesh[];
  centerX: number;
  centerZ: number;
}

interface FadeState {
  startedAt: number;
  duration: number;
}

export interface GroundBoundsMeters {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface ShadowFrustumFit {
  target: [number, number, number];
  lightPosition: [number, number, number];
  left: number;
  right: number;
  top: number;
  bottom: number;
  near: number;
  far: number;
  width: number;
  height: number;
  texelSize: number;
}

export function computeSunDirection(
  azimuthDeg = SUN_AZIMUTH_DEG,
  elevationDeg = SUN_ELEVATION_DEG,
): { x: number; y: number; z: number } {
  const az = azimuthDeg * (Math.PI / 180);
  const el = elevationDeg * (Math.PI / 180);
  const cosEl = Math.cos(el);
  const x = Math.sin(az) * cosEl;
  const y = Math.sin(el);
  const z = -Math.cos(az) * cosEl;
  const len = Math.hypot(x, y, z) || 1;
  return { x: x / len, y: y / len, z: z / len };
}

export function computeShadowFrustum(
  studyBounds: BuildingBoundsMeters,
  visibleGroundBounds: GroundBoundsMeters | null,
  sunDirection: { x: number; y: number; z: number },
  shadowMapSize: number,
  paddingMeters = 12,
): ShadowFrustumFit {
  const shadowMargin = Math.max(18, Math.ceil(studyBounds.maxY * 1.45));
  const rawMinX = studyBounds.minX - shadowMargin;
  const rawMaxX = studyBounds.maxX + shadowMargin;
  const rawMinZ = studyBounds.minZ - shadowMargin;
  const rawMaxZ = studyBounds.maxZ + shadowMargin;

  let minX = visibleGroundBounds ? Math.max(rawMinX, visibleGroundBounds.minX - paddingMeters) : rawMinX;
  let maxX = visibleGroundBounds ? Math.min(rawMaxX, visibleGroundBounds.maxX + paddingMeters) : rawMaxX;
  let minZ = visibleGroundBounds ? Math.max(rawMinZ, visibleGroundBounds.minZ - paddingMeters) : rawMinZ;
  let maxZ = visibleGroundBounds ? Math.min(rawMaxZ, visibleGroundBounds.maxZ + paddingMeters) : rawMaxZ;

  if (maxX <= minX || maxZ <= minZ) {
    minX = rawMinX;
    maxX = rawMaxX;
    minZ = rawMinZ;
    maxZ = rawMaxZ;
  }

  const sunVec = new Vector3(sunDirection.x, sunDirection.y, sunDirection.z).normalize();
  const refUp = Math.abs(sunVec.y) > 0.99 ? new Vector3(0, 0, -1) : new Vector3(0, 1, 0);
  const right = new Vector3().crossVectors(refUp, sunVec).normalize();
  const lightUp = new Vector3().crossVectors(sunVec, right).normalize();

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let maxW = -Infinity;

  const xs = [minX, maxX];
  const ys = [0, Math.max(1, studyBounds.maxY)];
  const zs = [minZ, maxZ];

  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const u = x * right.x + y * right.y + z * right.z;
        const v = x * lightUp.x + y * lightUp.y + z * lightUp.z;
        const w = x * sunVec.x + y * sunVec.y + z * sunVec.z;
        if (u < minU) minU = u;
        if (u > maxU) maxU = u;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
        if (w > maxW) maxW = w;
      }
    }
  }

  const sizeStep = 16;
  const mapRes = Math.max(256, shadowMapSize);
  const width = Math.max(32, Math.ceil((maxU - minU) / sizeStep) * sizeStep);
  const height = Math.max(32, Math.ceil((maxV - minV) / sizeStep) * sizeStep);
  const texelU = width / mapRes;
  const texelV = height / mapRes;

  const snappedCenterU = Math.round(((minU + maxU) * 0.5) / texelU) * texelU;
  const snappedCenterV = Math.round(((minV + maxV) * 0.5) / texelV) * texelV;

  const targetVec = new Vector3()
    .addScaledVector(right, snappedCenterU)
    .addScaledVector(lightUp, snappedCenterV);
  const studyCenterX = (studyBounds.minX + studyBounds.maxX) * 0.5;
  const studyCenterZ = (studyBounds.minZ + studyBounds.maxZ) * 0.5;
  const studyRadius = Math.hypot(
    (studyBounds.maxX - studyBounds.minX) * 0.5 + shadowMargin,
    Math.max(1, studyBounds.maxY),
    (studyBounds.maxZ - studyBounds.minZ) * 0.5 + shadowMargin,
  );
  const studyMaxW = Math.max(maxW, Math.abs(studyCenterX * sunVec.x + studyCenterZ * sunVec.z) + studyRadius);
  const lightDistance = Math.max(200, Math.ceil(studyMaxW / sizeStep) * sizeStep + 80);
  const lightPos = targetVec.clone().addScaledVector(sunVec, lightDistance);
  const far = lightDistance + Math.ceil(studyRadius / sizeStep) * sizeStep + 120;

  return {
    target: [targetVec.x, targetVec.y, targetVec.z],
    lightPosition: [lightPos.x, lightPos.y, lightPos.z],
    left: -width * 0.5,
    right: width * 0.5,
    top: height * 0.5,
    bottom: -height * 0.5,
    near: 1,
    far,
    width,
    height,
    texelSize: Math.max(texelU, texelV),
  };
}

export class BuildingsLayer implements CustomLayerInterface {
  readonly id = 'three-buildings';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  readonly centroid: [number, number];
  readonly totalTriangles: number;
  readonly roadTriangles: number;
  readonly buildingCount: number;
  readonly buildDurationMs: number;
  readonly aoBakeDurationMs: number;
  readonly boundsMeters: BuildingBoundsMeters;
  readonly stats: BuildingGeometryStats;
  shadowsEnabled: boolean;

  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly sun: DirectionalLight;
  private readonly groundReceiver: Mesh;
  private readonly groundMaterial: ShadowMaterial;
  private readonly groundAoMesh: Mesh | null;
  private readonly groundAoMaterial: MeshBasicMaterial | null;
  private readonly groundAoTexture: DataTexture | null;
  private readonly roadMesh: Mesh | null;
  private readonly roadMaterial: MeshStandardMaterial | null;
  private readonly blockGroup: Group;
  private readonly propsRootGroup: Group;
  private readonly towersGroup: Group;
  private readonly clearedGroundGroup: Group;
  private readonly uncoveredGroundGroup: Group;
  private readonly landscapeRootGroup: Group;
  private readonly landscapeMaterial: MeshStandardMaterial;
  private readonly sharedLandscapeGeometries: Record<LandscapeKind, BufferGeometry> | null;
  private readonly towerFrameMaterial: MeshStandardMaterial;
  private readonly sharedPropGeometries: Record<PropKind, BufferGeometry> | null;
  private readonly propCounts: Record<PropKind, number>;
  private readonly landscapeCounts: Record<LandscapeKind, number> = { tree: 0, shrub: 0 };
  private readonly roadSegmentsXZ: RoadSegmentXZ[] = [];
  private readonly blocks = new Map<string, BlockEntry>();
  private readonly blockGrounds = new Map<string, BlockGroundEntry>();
  private readonly activeBlockSet = new Set<string>();
  private readonly towers = new Map<string, TowerEntry>();
  private readonly cachedTowerProgress = new Map<string, number>();
  private readonly buildingFeatures: readonly BuildingFeature[];
  private readonly featuresById = new Map<string, BuildingFeature>();
  private readonly clearedSet = new Set<string>();
  private readonly fading = new Map<string, FadeState>();
  private readonly modelToMercator: Matrix4;
  private readonly selectionMaterial: MeshStandardMaterial;
  private readonly fog: FogExp2;
  private readonly hemisphere: HemisphereLight;
  private readonly callbacks: BuildingsLayerCallbacks;
  private sunDirection: { x: number; y: number; z: number };

  private map: MapInstance | null = null;
  private renderer: WebGLRenderer | null = null;
  private selectionMesh: Mesh | null = null;
  private selectedBlockId: string | null = null;
  private selectedBuildingId: string | null = null;
  private selectedProposedId: string | null = null;
  private selectedHighlightBlockId: string | null = null;
  private fadeHandle = 0;
  private visible = true;
  private roadsVisible = true;
  private anyTowerVisible = false;
  private groundAoEnabled: boolean;
  private layerToggles: ThreeLayerToggles;
  private qualityTier: QualityTier;
  private sunTimeHours = DEFAULT_SUN_TIME_HOURS;
  private readonly explicitQualityParam: 'low' | 'high' | null;
  private mode: SceneMode;
  private shadowMapSize = DEFAULT_SHADOW_MAP_SIZE;
  private towerMaxY = 0;
  private lastFrustumKey = '';
  private lastFrustumUpdateMs = 0;
  private lastShadowRebuildMs = 0;
  private pendingShadowTimer = 0;
  private readonly phaseTweens = new Map<string, { startedAt: number; duration: number; from: number; to: number }>();
  private autoQualityWindowEnd = 0;
  private autoQualitySamples: number[] = [];
  private autoQualityPrevFrameMs = 0;
  private lastCanvasWidth = 0;
  private lastCanvasHeight = 0;
  private runtimeErrorReported = false;
  private contextLost = false;
  private devLastMoveFrameMs = 0;
  private devOrbitSamples: number[] = [];
  private devLoggedInitialRender = false;
  private devRenderCount = 0;
  private devBenchDone = false;
  private devGpuBenchRunning = false;
  private devOnMoveEnd: (() => void) | null = null;
  private onMoveFrustum: (() => void) | null = null;
  private onMoveEndFrustum: (() => void) | null = null;
  private onResizeHandler: (() => void) | null = null;
  private onContextLostHandler: ((e: Event) => void) | null = null;
  private onContextRestoredHandler: (() => void) | null = null;

  private readonly tmpMvp = new Matrix4();
  private readonly tmpMain = new Matrix4();
  private readonly tmpProj = new Matrix4();
  private readonly tmpInvProj = new Matrix4();
  private readonly tmpView = new Matrix4();
  private readonly tmpScale = new Matrix4();
  private readonly tmpInvScale = new Matrix4();

  constructor(
    features: readonly BuildingFeature[],
    initialMode: SceneMode = 'massing',
    shadowsEnabled = ENABLE_SHADOWS_DEFAULT && !isLowQualityRequested(),
    roadFeatures: readonly RoadFeature[] = [],
    blockFeatures: readonly BlockFeature[] = [],
    callbacks: BuildingsLayerCallbacks = {},
  ) {
    this.mode = initialMode;
    this.callbacks = callbacks;
    this.explicitQualityParam = getExplicitQualityParam();
    const isMinimal = !shadowsEnabled || isLowQualityRequested();
    const initialToggleDefaults = isMinimal
      ? { shadows: false, facadeDetail: false, roofProps: false, landscaping: false, groundShading: false }
      : { ...DEFAULT_THREE_LAYER_TOGGLES, ...callbacks.initialToggles, ...(!shadowsEnabled ? { shadows: false } : {}) };
    this.layerToggles = initialToggleDefaults;
    this.shadowsEnabled = !isMinimal && this.layerToggles.shadows;
    this.qualityTier = isMinimal ? 'minimal' : (this.explicitQualityParam === 'high' ? 'high_4096' : this.shadowsEnabled ? 'balanced_2048' : 'no_shadows');
    this.shadowMapSize = this.qualityTier === 'high_4096' ? 4096 : DEFAULT_SHADOW_MAP_SIZE;
    this.sunTimeHours = callbacks.initialSunHours ?? DEFAULT_SUN_TIME_HOURS;
    const solar = computeMumbaiSolarPosition(this.sunTimeHours);
    this.buildingFeatures = features;
    this.sunDirection = computeSunDirection(solar.azimuthDeg, solar.elevationDeg);

    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    this.groundAoEnabled = !isMinimal && this.layerToggles.groundShading && !(searchParams?.has('nogroundao'));
    const skipRoadsFlag = Boolean(searchParams?.has('noroads'));

    for (const feature of features) {
      const buildingId = feature.properties?.building_id;
      if (typeof buildingId === 'string' && buildingId.length > 0) {
        this.featuresById.set(buildingId, feature);
      }
    }

    const usePalette = initialMode !== 'massing';
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const built = buildBuildingGeometries(features, undefined, usePalette);
    const endMs = typeof performance !== 'undefined' ? performance.now() : Date.now();

    this.centroid = built.centroid;
    this.totalTriangles = built.totalTriangles;
    this.buildingCount = built.buildingCount;
    this.buildDurationMs = endMs - startMs;
    this.boundsMeters = built.boundsMeters;
    this.stats = built.stats;

    this.scene = new Scene();
    this.fog = new FogExp2(FOG_COLORS[initialMode], 0.00045);
    this.scene.fog = this.fog;

    this.camera = new PerspectiveCamera();
    this.camera.matrixAutoUpdate = false;

    this.sun = new DirectionalLight(solar.sunColorHex, solar.directionalIntensity);
    this.sun.castShadow = this.shadowsEnabled;
    this.sun.shadow.bias = DEFAULT_SHADOW_BIAS;
    this.sun.shadow.normalBias = DEFAULT_SHADOW_NORMAL_BIAS;
    this.sun.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    const initialFit = computeShadowFrustum(this.boundsMeters, null, this.sunDirection, this.shadowMapSize);
    this.applyShadowFrustum(initialFit);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.hemisphere = new HemisphereLight('#e6eff7', '#8b7f6e', solar.hemisphereIntensity);
    this.scene.add(this.hemisphere);

    const spanX = Math.max(200, this.boundsMeters.maxX - this.boundsMeters.minX + 140);
    const spanZ = Math.max(200, this.boundsMeters.maxZ - this.boundsMeters.minZ + 140);
    const groundGeom = new PlaneGeometry(spanX, spanZ);
    groundGeom.rotateX(-Math.PI / 2);
    this.groundMaterial = new ShadowMaterial({
      color: '#0b1218',
      opacity: SHADOW_OPACITY,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    this.groundReceiver = new Mesh(groundGeom, this.groundMaterial);
    this.groundReceiver.position.set(
      (this.boundsMeters.minX + this.boundsMeters.maxX) * 0.5,
      -0.02,
      (this.boundsMeters.minZ + this.boundsMeters.maxZ) * 0.5,
    );
    this.groundReceiver.receiveShadow = this.shadowsEnabled;
    this.groundReceiver.castShadow = false;
    this.groundReceiver.visible = this.shadowsEnabled;
    this.groundReceiver.frustumCulled = false;
    this.groundReceiver.renderOrder = 2;
    this.scene.add(this.groundReceiver);

    // Baked Contact Ground AO plane (just above shadow receiver, disabled when quality=low)
    let aoMs = 0;
    if (!isMinimal && features.length > 0 && !(searchParams?.has('nogroundao'))) {
      const aoStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const bakedAo = bakeGroundAoMap(features, this.centroid, this.boundsMeters, {
        radiusM: GROUND_AO_RADIUS_M,
        strength: GROUND_AO_STRENGTH,
        maxDimPx: GROUND_AO_MAX_DIM_PX,
      });
      aoMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - aoStart;

      const aoTex = new DataTexture(bakedAo.rgba, bakedAo.spec.width, bakedAo.spec.height, RGBAFormat);
      aoTex.minFilter = LinearFilter;
      aoTex.magFilter = LinearFilter;
      aoTex.wrapS = ClampToEdgeWrapping;
      aoTex.wrapT = ClampToEdgeWrapping;
      aoTex.flipY = false;
      aoTex.needsUpdate = true;

      const aoPlane = new PlaneGeometry(bakedAo.spec.spanX, bakedAo.spec.spanZ);
      aoPlane.rotateX(-Math.PI / 2);
      const aoMat = new MeshBasicMaterial({
        map: aoTex,
        transparent: true,
        depthWrite: false,
        fog: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const aoMesh = new Mesh(aoPlane, aoMat);
      aoMesh.position.set(
        bakedAo.spec.minX + bakedAo.spec.spanX * 0.5,
        -0.015,
        bakedAo.spec.minZ + bakedAo.spec.spanZ * 0.5,
      );
      aoMesh.castShadow = false;
      aoMesh.receiveShadow = false;
      aoMesh.visible = this.groundAoEnabled;
      aoMesh.frustumCulled = false;
      aoMesh.renderOrder = 3;
      this.scene.add(aoMesh);

      this.groundAoTexture = aoTex;
      this.groundAoMaterial = aoMat;
      this.groundAoMesh = aoMesh;
    } else {
      this.groundAoTexture = null;
      this.groundAoMaterial = null;
      this.groundAoMesh = null;
    }
    this.aoBakeDurationMs = aoMs;

    for (const rf of roadFeatures) {
      const geom = rf.geometry as { type?: string; coordinates?: unknown } | undefined;
      const lines = geom?.type === 'LineString'
        ? [geom.coordinates as number[][]]
        : geom?.type === 'MultiLineString'
          ? (geom.coordinates as number[][][])
          : [];
      for (const line of lines) {
        if (!Array.isArray(line)) continue;
        for (let i = 0; i + 1 < line.length; i += 1) {
          const p0 = line[i];
          const p1 = line[i + 1];
          if (!Array.isArray(p0) || !Array.isArray(p1) || p0.length < 2 || p1.length < 2) continue;
          const a = projectLonLatToMeters(p0[0], p0[1], this.centroid);
          const b = projectLonLatToMeters(p1[0], p1[1], this.centroid);
          this.roadSegmentsXZ.push({ ax: a.x, az: -a.y, bx: b.x, bz: -b.y });
        }
      }
    }

    // Road & lane ribbon mesh (one merged mesh with rounded caps & 3 m free-end alpha fade)
    if (!skipRoadsFlag && roadFeatures.length > 0) {
      const roadsBuilt = buildRoadRibbonsGeometry(roadFeatures, this.centroid);
      this.roadTriangles = roadsBuilt.triangleCount;
      if (roadsBuilt.triangleCount > 0) {
        const roadMat = new MeshStandardMaterial({
          color: ROAD_MODE_COLORS[initialMode],
          vertexColors: true,
          roughness: 0.92,
          metalness: 0.02,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -2,
        });
        const roadMesh = new Mesh(roadsBuilt.geometry, roadMat);
        roadMesh.name = 'road-ribbons';
        roadMesh.frustumCulled = false;
        roadMesh.castShadow = false;
        roadMesh.receiveShadow = this.shadowsEnabled;
        roadMesh.renderOrder = 4;
        this.scene.add(roadMesh);
        this.roadMaterial = roadMat;
        this.roadMesh = roadMesh;
      } else {
        roadsBuilt.geometry.dispose();
        this.roadMaterial = null;
        this.roadMesh = null;
      }
    } else {
      this.roadTriangles = 0;
      this.roadMaterial = null;
      this.roadMesh = null;
    }

    const detailActiveInit = !isMinimal && this.layerToggles.groundShading && initialMode !== 'massing';
    this.uncoveredGroundGroup = new Group();
    this.scene.add(this.uncoveredGroundGroup);
    this.clearedGroundGroup = new Group();
    this.scene.add(this.clearedGroundGroup);
    this.blockGroup = new Group();
    this.scene.add(this.blockGroup);
    this.propsRootGroup = new Group();
    this.scene.add(this.propsRootGroup);
    this.towersGroup = new Group();
    this.scene.add(this.towersGroup);
    this.landscapeRootGroup = new Group();
    this.scene.add(this.landscapeRootGroup);
    this.landscapeMaterial = new MeshStandardMaterial({
      color: initialMode === 'massing' ? '#c8c2b6' : '#ffffff',
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.02,
    });
    this.sharedLandscapeGeometries = !isMinimal ? createLandscapeGeometries() : null;
    this.towerFrameMaterial = new MeshStandardMaterial({
      color: '#d88738',
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
    });

    if (blockFeatures.length > 0) {
      const builtGrounds = buildBlockGroundMeshes(blockFeatures, this.centroid);
      for (const poly of builtGrounds) {
        const clearedMaterial = new MeshStandardMaterial({
          color: initialMode === 'massing' ? '#d9d5cb' : CLEARED_GROUND_COLOR,
          roughness: 0.94,
          metalness: 0.02,
        });
        const clearedUniforms = applyClearedGroundShader(clearedMaterial, {
          detail: detailActiveInit,
          phaseState: 1.0,
          towerObbs: [],
        });
        const clearedMesh = new Mesh(poly.clearedGeometry, clearedMaterial);
        clearedMesh.name = `cleared-ground-${poly.blockId}`;
        clearedMesh.frustumCulled = false;
        clearedMesh.castShadow = false;
        clearedMesh.receiveShadow = this.shadowsEnabled;
        clearedMesh.visible = false;
        clearedMesh.renderOrder = 1;
        this.clearedGroundGroup.add(clearedMesh);

        const uncoveredMaterial = new MeshStandardMaterial({
          color: initialMode === 'massing' ? '#e1ddd3' : UNCOVERED_GROUND_COLOR,
          roughness: 0.96,
          metalness: 0.01,
        });
        const uncoveredUniforms = applyUncoveredGroundShader(uncoveredMaterial, detailActiveInit);
        const uncoveredMesh = new Mesh(poly.uncoveredGeometry, uncoveredMaterial);
        uncoveredMesh.name = `uncovered-ground-${poly.blockId}`;
        uncoveredMesh.frustumCulled = false;
        uncoveredMesh.castShadow = false;
        uncoveredMesh.receiveShadow = this.shadowsEnabled;
        uncoveredMesh.visible = true;
        uncoveredMesh.renderOrder = 0;
        this.uncoveredGroundGroup.add(uncoveredMesh);

        const landscapeGroup = new Group();
        landscapeGroup.name = `landscape-${poly.blockId}`;
        landscapeGroup.visible = false;
        this.landscapeRootGroup.add(landscapeGroup);

        this.blockGrounds.set(poly.blockId, {
          polygon: poly,
          clearedMesh,
          clearedMaterial,
          clearedUniforms,
          uncoveredMesh,
          uncoveredMaterial,
          uncoveredUniforms,
          landscapeGroup,
          landscapeMeshes: [],
        });
      }
    }

    const propsPlan = !isMinimal ? generateRoofProps(built.roofs) : null;
    this.propCounts = propsPlan ? { ...propsPlan.counts } : { waterTank: 0, ventPipe: 0, antennaDish: 0 };
    this.sharedPropGeometries = !isMinimal && propsPlan && propsPlan.placements.length > 0
      ? createPropGeometries()
      : null;

    const dummyMat = new Matrix4();
    const dummyPos = new Vector3();
    const dummyQuat = new Quaternion();
    const dummyEuler = new Euler();
    const dummyScale = new Vector3();
    const dummyColor = new Color();
    const propBaseColor = initialMode === 'massing' ? '#c8c2b6' : '#ffffff';
    const facadeActive = !isMinimal && this.layerToggles.facadeDetail && initialMode !== 'massing';

    if (import.meta.env.DEV) {
      console.info(
        `[three-buildings] built ${this.buildingCount} buildings in ${this.buildDurationMs.toFixed(1)} ms ` +
        `(${built.blocks.size} block meshes, ${this.totalTriangles} triangles; roof=${this.stats.roofTriangles}, wall=${this.stats.wallTriangles}, road=${this.roadTriangles}, groundAO=${this.aoBakeDurationMs.toFixed(1)} ms)`,
      );
      console.info(
        `[three-buildings] storeys=${JSON.stringify(this.stats.storeys)} roofs=${JSON.stringify(this.stats.roofTypes)} props=${JSON.stringify(this.propCounts)}`,
      );
      if (built.skippedIds.length > 0) {
        console.info(`[three-buildings] skipped ${built.skippedIds.length} degenerate polygons: ${built.skippedIds.join(', ')}`);
      }
    }

    for (const [blockId, geometry] of built.blocks) {
      const material = new MeshStandardMaterial({
        color: MODE_BASE_COLORS[initialMode],
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.02,
      });
      const facadeUniforms = applyFacadeShader(material, facadeActive);
      const mesh = new Mesh(geometry, material);
      mesh.name = blockId;
      mesh.frustumCulled = false;
      mesh.castShadow = this.shadowsEnabled;
      mesh.receiveShadow = this.shadowsEnabled;
      this.blockGroup.add(mesh);

      const propGroup = new Group();
      propGroup.name = `props-${blockId}`;
      this.propsRootGroup.add(propGroup);

      const propMaterial = new MeshStandardMaterial({
        color: propBaseColor,
        roughness: 0.78,
        metalness: 0.08,
      });
      const propMeshes: InstancedMesh[] = [];
      const blockBucket = propsPlan?.byBlock.get(blockId);
      if (this.sharedPropGeometries && blockBucket) {
        for (const kind of ['waterTank', 'ventPipe', 'antennaDish'] as const) {
          const items = blockBucket[kind];
          if (!items.length) continue;
          const imesh = new InstancedMesh(this.sharedPropGeometries[kind], propMaterial, items.length);
          imesh.frustumCulled = false;
          imesh.castShadow = this.shadowsEnabled;
          imesh.receiveShadow = this.shadowsEnabled;
          for (let i = 0; i < items.length; i += 1) {
            const p = items[i];
            dummyPos.set(p.x, p.y, p.z);
            dummyEuler.set(0, p.yaw, 0);
            dummyQuat.setFromEuler(dummyEuler);
            dummyScale.setScalar(p.scale);
            dummyMat.compose(dummyPos, dummyQuat, dummyScale);
            imesh.setMatrixAt(i, dummyMat);
            dummyColor.set(p.colorHex);
            imesh.setColorAt(i, dummyColor);
          }
          imesh.instanceMatrix.needsUpdate = true;
          if (imesh.instanceColor) imesh.instanceColor.needsUpdate = true;
          propGroup.add(imesh);
          propMeshes.push(imesh);
        }
      }

      const bbox = geometry.boundingBox;
      const centerX = bbox ? (bbox.min.x + bbox.max.x) * 0.5 : 0;
      const centerZ = bbox ? (bbox.min.z + bbox.max.z) * 0.5 : 0;
      this.blocks.set(blockId, { mesh, material, facadeUniforms, propGroup, propMaterial, propMeshes, centerX, centerZ });
    }

    this.selectionMaterial = new MeshStandardMaterial({
      color: SELECTED_COLOR,
      vertexColors: true,
      roughness: 0.85,
      metalness: 0.04,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const merc = MercatorCoordinate.fromLngLat(this.centroid, 0);
    const scale = merc.meterInMercatorCoordinateUnits();
    const rotationX = new Matrix4().makeRotationX(Math.PI / 2);
    this.modelToMercator = new Matrix4()
      .makeTranslation(merc.x, merc.y, merc.z ?? 0)
      .scale(new Vector3(scale, -scale, scale))
      .multiply(rotationX);
  }

  getBlockCount(): number {
    return this.blocks.size;
  }

  getTotalTriangles(): number {
    return this.totalTriangles;
  }

  getRoadTriangleCount(): number {
    return this.roadTriangles;
  }

  hasGroundAo(): boolean {
    return this.groundAoMesh !== null;
  }

  getShadowMapSize(): number {
    return this.shadowMapSize;
  }

  areShadowsEnabled(): boolean {
    return this.shadowsEnabled;
  }

  getPropCounts(): Record<PropKind, number> {
    return { ...this.propCounts };
  }

  isBlockPropVisible(blockId: string): boolean {
    return this.blocks.get(blockId)?.propGroup.visible ?? false;
  }

  isFacadeDetailActive(): boolean {
    for (const entry of this.blocks.values()) {
      if (entry.facadeUniforms.uFacadeDetail.value > 0.5) return true;
    }
    return false;
  }

  getTowerCount(): number {
    return this.towers.size;
  }

  getLandscapeCounts(): Record<LandscapeKind, number> {
    return { ...this.landscapeCounts };
  }

  isBlockClearedGroundVisible(blockId: string): boolean {
    return this.blockGrounds.get(blockId)?.clearedMesh.visible ?? false;
  }

  isBlockUncoveredGroundVisible(blockId: string): boolean {
    const entry = this.blockGrounds.get(blockId);
    return Boolean(entry && this.uncoveredGroundGroup.visible && entry.uncoveredMesh.visible);
  }

  isBlockLandscapeVisible(blockId: string): boolean {
    return this.blockGrounds.get(blockId)?.landscapeGroup.visible ?? false;
  }

  isClearedGroundDetailActive(): boolean {
    for (const bg of this.blockGrounds.values()) {
      if (bg.clearedUniforms.uDetail.value > 0.5) return true;
    }
    return false;
  }

  isGlazingDetailActive(): boolean {
    for (const entry of this.towers.values()) {
      if (entry.uniforms.uGlazingDetail.value > 0.5) return true;
    }
    return false;
  }

  getTowerState(buildingId: string): {
    visible: boolean;
    castShadow: boolean;
    receiveShadow: boolean;
    frameVisible: boolean;
    revealHeight: number;
    solidHeight: number;
    floors: number;
    builtHeight: number;
    state: TowerRevealState['state'];
    usedSetback: boolean;
  } | null {
    const entry = this.towers.get(buildingId);
    if (!entry) return null;
    return {
      visible: entry.mesh.visible,
      castShadow: entry.mesh.castShadow,
      receiveShadow: entry.mesh.receiveShadow,
      frameVisible: entry.frameMesh.visible,
      revealHeight: entry.uniforms.uRevealHeight.value,
      solidHeight: entry.reveal.solidHeight,
      floors: entry.built.floors,
      builtHeight: entry.built.builtHeight,
      state: entry.reveal.state,
      usedSetback: entry.built.usedSetback,
    };
  }

  setProposedTowers(features: readonly ProposedTowerFeature[]): void {
    this.disposeTowers();
    const glazingActive = this.qualityTier !== 'minimal' && this.layerToggles.facadeDetail && this.mode !== 'massing';
    let maxY = 0;
    let minFloors = Infinity;
    let maxFloors = 0;
    const heightDiffs: string[] = [];
    const skippedSetbacks: string[] = [];

    for (const feature of features) {
      const built = buildTowerGeometry(feature, this.centroid, this.roadSegmentsXZ);
      if (!built) continue;

      const material = new MeshStandardMaterial({
        color: this.mode === 'massing' ? TOWER_MASSING_COLOR : TOWER_CONCRETE_COLOR,
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.04,
      });
      const depthMaterial = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
      const uniforms = applyGlazingShader(material, depthMaterial, {
        revealHeight: 0,
        glazingDetail: glazingActive,
        completed: false,
        emissiveGlow: TOWER_EMISSIVE_WINDOW_GLOW,
        accentHex: built.accentHex,
      });

      const mesh = new Mesh(built.solidGeometry, material);
      mesh.customDepthMaterial = depthMaterial;
      mesh.name = `tower-${built.buildingId}`;
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = this.shadowsEnabled;
      mesh.visible = false;

      const frameMesh = new Mesh(built.podiumFrameGeometry, this.towerFrameMaterial);
      frameMesh.name = `tower-frame-${built.buildingId}`;
      frameMesh.frustumCulled = false;
      frameMesh.castShadow = false;
      frameMesh.receiveShadow = this.shadowsEnabled;
      frameMesh.visible = false;

      this.towersGroup.add(mesh);
      this.towersGroup.add(frameMesh);

      const reveal = computeTowerRevealState(0, built.floors, TOWER_FLOOR_HEIGHT_M);
      this.towers.set(built.buildingId, {
        built,
        mesh,
        frameMesh,
        material,
        depthMaterial,
        uniforms,
        progress01: 0,
        reveal,
      });

      if (built.boundsMeters.maxY > maxY) maxY = built.boundsMeters.maxY;
      if (built.floors < minFloors) minFloors = built.floors;
      if (built.floors > maxFloors) maxFloors = built.floors;
      if (Math.abs(built.heightDeltaM) > 1e-3) {
        heightDiffs.push(`${built.buildingId}:${built.heightDeltaM.toFixed(2)}m`);
      }
      if (built.skippedSetback) {
        skippedSetbacks.push(built.buildingId);
      }
    }

    this.towerMaxY = maxY;
    this.rebuildClearedGroundsAndLandscaping();
    if (import.meta.env.DEV && this.towers.size > 0) {
      console.info(
        `[three-buildings] built ${this.towers.size} concept towers (floors=${minFloors}..${maxFloors}, maxY=${maxY.toFixed(1)} m, heightDiffs=${heightDiffs.length ? heightDiffs.join(',') : 'none'}, skippedSetbacks=${skippedSetbacks.length ? skippedSetbacks.join(',') : 'none'}, landscape=${JSON.stringify(this.landscapeCounts)})`,
      );
    }

    if (this.cachedTowerProgress.size > 0) {
      this.setProposedProgress(this.cachedTowerProgress, false);
    }
    this.updateTowerMaterials();
    this.updateShadowFrustum(true);
    this.map?.triggerRepaint();
  }

  setProposedProgress(progressByBuilding: ReadonlyMap<string, number>, throttleShadow = false): void {
    this.cachedTowerProgress.clear();
    for (const [id, val] of progressByBuilding) {
      this.cachedTowerProgress.set(id, val);
    }

    let shadowChanged = false;
    let anyVisible = false;

    for (const [buildingId, entry] of this.towers) {
      const progress = progressByBuilding.get(buildingId) ?? 0;
      const reveal = computeTowerRevealState(progress, entry.built.floors, TOWER_FLOOR_HEIGHT_M);
      const prevReveal = entry.reveal;

      if (
        prevReveal.visible !== reveal.visible ||
        Math.abs(prevReveal.revealHeight - reveal.revealHeight) > 0.05 ||
        prevReveal.state !== reveal.state
      ) {
        if (reveal.visible || prevReveal.visible) {
          shadowChanged = true;
        }
      }

      entry.progress01 = progress;
      entry.reveal = reveal;
      entry.uniforms.uRevealHeight.value = reveal.revealHeight;
      entry.uniforms.uCompletedTint.value = reveal.state === 'completed' ? 1.0 : 0.0;

      entry.mesh.visible = reveal.visible;
      entry.mesh.castShadow = this.shadowsEnabled && reveal.visible;
      entry.mesh.receiveShadow = this.shadowsEnabled;

      if (reveal.state === 'active') {
        const targetGeom = reveal.usesPodiumFrame
          ? entry.built.podiumFrameGeometry
          : entry.built.upperFrameGeometry;
        if (entry.frameMesh.geometry !== targetGeom) {
          entry.frameMesh.geometry = targetGeom;
        }
        entry.frameMesh.position.y = reveal.solidHeight;
        const frac = Math.min(1, Math.max(0.35, (reveal.revealHeight - reveal.solidHeight) / TOWER_FLOOR_HEIGHT_M));
        entry.frameMesh.scale.y = frac;
        entry.frameMesh.visible = true;
        entry.frameMesh.castShadow = this.shadowsEnabled;
        entry.frameMesh.receiveShadow = this.shadowsEnabled;
      } else {
        entry.frameMesh.visible = false;
        entry.frameMesh.castShadow = false;
      }

      if (reveal.visible) anyVisible = true;
    }

    this.anyTowerVisible = anyVisible;
    this.groundReceiver.visible = this.shadowsEnabled && (this.visible || this.anyTowerVisible);
    this.updateTowerMaterials();
    if (shadowChanged) {
      if (throttleShadow) {
        this.markShadowDirtyThrottled();
      } else {
        this.markShadowDirty();
      }
    }
    this.map?.triggerRepaint();
  }

  setSelectedProposed(proposedId: string | null, blockId: string | null): void {
    const nextProp = proposedId && proposedId.length > 0 ? proposedId : null;
    const nextBlk = blockId && blockId.length > 0 ? blockId : null;
    if (this.selectedProposedId === nextProp && this.selectedHighlightBlockId === nextBlk) return;
    this.selectedProposedId = nextProp;
    this.selectedHighlightBlockId = nextBlk;
    this.updateTowerMaterials();
    this.map?.triggerRepaint();
  }

  private updateTowerMaterials(): void {
    const glazingActive = this.qualityTier !== 'minimal' && this.layerToggles.facadeDetail && this.mode !== 'massing';
    for (const [id, entry] of this.towers) {
      entry.uniforms.uGlazingDetail.value = glazingActive ? 1.0 : 0.0;
      const isSelectedTower = this.selectedProposedId === id;
      const isSelectedBlock = !this.selectedProposedId && this.selectedHighlightBlockId !== null
        && entry.built.geometryId === this.selectedHighlightBlockId;

      if (isSelectedTower) {
        entry.material.color.set(TOWER_SELECTED_COLOR);
      } else if (isSelectedBlock) {
        entry.material.color.set(TOWER_BLOCK_SELECTED_COLOR);
      } else if (this.mode === 'massing') {
        entry.material.color.set(TOWER_MASSING_COLOR);
      } else if (entry.reveal.state === 'active') {
        entry.material.color.set(TOWER_ACTIVE_ACCENT_COLOR);
      } else {
        entry.material.color.set(TOWER_CONCRETE_COLOR);
      }
    }
  }

  private disposeTowers(): void {
    for (const entry of this.towers.values()) {
      this.towersGroup.remove(entry.mesh);
      this.towersGroup.remove(entry.frameMesh);
      entry.built.solidGeometry.dispose();
      entry.built.podiumFrameGeometry.dispose();
      if (entry.built.upperFrameGeometry !== entry.built.podiumFrameGeometry) {
        entry.built.upperFrameGeometry.dispose();
      }
      entry.material.dispose();
      entry.depthMaterial.dispose();
    }
    this.disposeLandscapeMeshes();
    this.towers.clear();
    this.towerMaxY = 0;
    this.anyTowerVisible = false;
  }

  private disposeLandscapeMeshes(): void {
    this.landscapeCounts.tree = 0;
    this.landscapeCounts.shrub = 0;
    for (const bg of this.blockGrounds.values()) {
      for (const lm of bg.landscapeMeshes) {
        bg.landscapeGroup.remove(lm);
        lm.dispose();
      }
      bg.landscapeMeshes = [];
      bg.landscapeGroup.visible = false;
      updateClearedGroundTowers(bg.clearedUniforms, []);
    }
  }

  private rebuildClearedGroundsAndLandscaping(): void {
    this.disposeLandscapeMeshes();
    if (this.blockGrounds.size === 0) return;

    const obbsByBlock = new Map<string, OBB[]>();
    const ringsByBlock = new Map<string, Point2D[][]>();
    for (const entry of this.towers.values()) {
      const bId = entry.built.geometryId || entry.built.blockId;
      if (!bId) continue;
      const obbList = obbsByBlock.get(bId) ?? [];
      obbList.push(entry.built.obb);
      obbsByBlock.set(bId, obbList);
      const ringList = ringsByBlock.get(bId) ?? [];
      ringList.push(entry.built.outerRing);
      ringsByBlock.set(bId, ringList);
    }

    const targets = [];
    for (const [blockId, bg] of this.blockGrounds) {
      updateClearedGroundTowers(bg.clearedUniforms, obbsByBlock.get(blockId) ?? []);
      const towerRings = ringsByBlock.get(blockId) ?? [];
      if (towerRings.length > 0) {
        targets.push({
          blockId,
          outerRing: bg.polygon.outerRing,
          holes: bg.polygon.holes,
          towerOuterRings: towerRings,
        });
      }
    }

    if (!this.sharedLandscapeGeometries || targets.length === 0) return;

    const plan = generateBlockLandscaping(targets);
    this.landscapeCounts.tree = plan.counts.tree;
    this.landscapeCounts.shrub = plan.counts.shrub;

    const dummyMat = new Matrix4();
    const dummyPos = new Vector3();
    const dummyQuat = new Quaternion();
    const dummyEuler = new Euler();
    const dummyScale = new Vector3();
    const dummyColor = new Color();

    for (const [blockId, bucket] of plan.byBlock) {
      const bg = this.blockGrounds.get(blockId);
      if (!bg) continue;
      for (const kind of ['tree', 'shrub'] as const) {
        const items = bucket[kind];
        if (!items.length) continue;
        const imesh = new InstancedMesh(this.sharedLandscapeGeometries[kind], this.landscapeMaterial, items.length);
        imesh.frustumCulled = false;
        imesh.castShadow = this.shadowsEnabled;
        imesh.receiveShadow = this.shadowsEnabled;
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          dummyPos.set(item.x, item.y, item.z);
          dummyEuler.set(0, item.yaw, 0);
          dummyQuat.setFromEuler(dummyEuler);
          dummyScale.setScalar(item.scale);
          dummyMat.compose(dummyPos, dummyQuat, dummyScale);
          imesh.setMatrixAt(i, dummyMat);
          dummyColor.set(item.colorHex);
          imesh.setColorAt(i, dummyColor);
        }
        imesh.instanceMatrix.needsUpdate = true;
        if (imesh.instanceColor) imesh.instanceColor.needsUpdate = true;
        bg.landscapeGroup.add(imesh);
        bg.landscapeMeshes.push(imesh);
      }
      const isCleared = this.clearedSet.has(blockId);
      const isActive = this.activeBlockSet.has(blockId);
      const showLandscape = isCleared && !isActive && this.qualityTier !== 'minimal' && this.layerToggles.landscaping;
      bg.landscapeGroup.visible = showLandscape;
    }
  }

  getBlockShadowState(blockId: string): { castShadow: boolean; receiveShadow: boolean } | null {
    const entry = this.blocks.get(blockId);
    if (!entry) return null;
    return { castShadow: entry.mesh.castShadow, receiveShadow: entry.mesh.receiveShadow };
  }

  isBlockVisible(blockId: string): boolean {
    return this.blocks.get(blockId)?.mesh.visible ?? false;
  }

  getBlockMaterialState(blockId: string): { opacity: number; transparent: boolean; depthWrite: boolean } | null {
    const entry = this.blocks.get(blockId);
    if (!entry) return null;
    return {
      opacity: entry.material.opacity,
      transparent: entry.material.transparent,
      depthWrite: entry.material.depthWrite,
    };
  }

  hasSelectionMesh(): boolean {
    return this.selectionMesh !== null && this.selectionMesh.visible;
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    const isMinimal = this.qualityTier === 'minimal';
    this.blockGroup.visible = visible;
    this.uncoveredGroundGroup.visible = visible;
    this.propsRootGroup.visible = !isMinimal && this.layerToggles.roofProps && visible;
    this.groundReceiver.visible = this.shadowsEnabled && (visible || this.anyTowerVisible);
    if (this.groundAoMesh) {
      this.groundAoMesh.visible = this.groundAoEnabled && visible;
    }
    this.updateSelectionVisibility();
    this.markShadowDirty();
    this.map?.triggerRepaint();
  }

  setRoadsVisible(visible: boolean): void {
    if (this.roadsVisible === visible) return;
    this.roadsVisible = visible;
    if (this.roadMesh) {
      this.roadMesh.visible = visible;
    }
    this.map?.triggerRepaint();
  }

  getLayerToggles(): ThreeLayerToggles {
    return { ...this.layerToggles };
  }

  getQualityTier(): QualityTier {
    return this.qualityTier;
  }

  getSunTimeHours(): number {
    return this.sunTimeHours;
  }

  getMemoryInfo(): { geometries: number; textures: number; programs: number } | null {
    if (!this.renderer) return null;
    const mem = this.renderer.info.memory;
    return {
      geometries: mem.geometries,
      textures: mem.textures,
      programs: this.renderer.info.programs?.length ?? 0,
    };
  }

  setLayerToggles(next: Partial<ThreeLayerToggles>): void {
    if (this.qualityTier === 'minimal') return;
    const merged: ThreeLayerToggles = { ...this.layerToggles, ...next };
    const changed = (Object.keys(merged) as (keyof ThreeLayerToggles)[]).some(
      (k) => merged[k] !== this.layerToggles[k],
    );
    if (!changed) return;
    this.layerToggles = merged;
    const nextShadows = Boolean(merged.shadows);
    const shadowsChanged = nextShadows !== this.shadowsEnabled;
    this.shadowsEnabled = nextShadows;
    if (nextShadows && this.qualityTier === 'no_shadows') {
      this.qualityTier = this.shadowMapSize === 4096 ? 'high_4096' : 'balanced_2048';
    } else if (!nextShadows && this.qualityTier !== 'no_shadows') {
      this.qualityTier = 'no_shadows';
    }
    this.applyCurrentVisualState(shadowsChanged);
  }

  applyQualityTier(tier: QualityTier): void {
    if (tier === this.qualityTier) return;
    this.qualityTier = tier;
    if (tier === 'high_4096') {
      this.shadowMapSize = 4096;
      this.layerToggles.shadows = true;
      this.shadowsEnabled = true;
    } else if (tier === 'balanced_2048') {
      this.shadowMapSize = 2048;
      this.layerToggles.shadows = true;
      this.shadowsEnabled = true;
    } else if (tier === 'no_shadows') {
      this.layerToggles.shadows = false;
      this.shadowsEnabled = false;
    } else {
      this.layerToggles = {
        shadows: false,
        facadeDetail: false,
        roofProps: false,
        landscaping: false,
        groundShading: false,
      };
      this.shadowsEnabled = false;
    }
    this.applyCurrentVisualState(true);
  }

  private applyCurrentVisualState(shadowsChanged: boolean): void {
    const isMinimal = this.qualityTier === 'minimal';
    const usePalette = this.mode !== 'massing';
    const facadeVal = !isMinimal && this.layerToggles.facadeDetail && usePalette ? 1.0 : 0.0;
    const groundDetailVal = !isMinimal && this.layerToggles.groundShading && usePalette ? 1.0 : 0.0;
    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    this.groundAoEnabled = !isMinimal && this.layerToggles.groundShading && !(searchParams?.has('nogroundao'));

    if (this.groundAoMesh) {
      this.groundAoMesh.visible = this.groundAoEnabled && this.visible;
    }
    this.groundReceiver.visible = this.shadowsEnabled && (this.visible || this.anyTowerVisible);
    this.groundReceiver.receiveShadow = this.shadowsEnabled;
    if (this.roadMesh) {
      this.roadMesh.receiveShadow = this.shadowsEnabled;
    }

    for (const entry of this.blocks.values()) {
      entry.facadeUniforms.uFacadeDetail.value = facadeVal;
      entry.mesh.castShadow = this.shadowsEnabled && entry.mesh.visible;
      entry.mesh.receiveShadow = this.shadowsEnabled;
      entry.propGroup.visible = !isMinimal && this.layerToggles.roofProps && entry.mesh.visible;
      for (const pm of entry.propMeshes) {
        pm.castShadow = this.shadowsEnabled && entry.propGroup.visible;
        pm.receiveShadow = this.shadowsEnabled;
      }
    }
    this.propsRootGroup.visible = !isMinimal && this.layerToggles.roofProps && this.visible;

    for (const [blockId, bg] of this.blockGrounds) {
      bg.clearedUniforms.uDetail.value = groundDetailVal;
      bg.uncoveredUniforms.uDetail.value = groundDetailVal;
      bg.clearedMesh.receiveShadow = this.shadowsEnabled;
      bg.uncoveredMesh.receiveShadow = this.shadowsEnabled;
      const isCleared = this.clearedSet.has(blockId);
      const isActive = this.activeBlockSet.has(blockId);
      const showLandscape = !isMinimal && this.layerToggles.landscaping && isCleared && !isActive;
      bg.landscapeGroup.visible = showLandscape;
      for (const lm of bg.landscapeMeshes) {
        lm.castShadow = this.shadowsEnabled && showLandscape;
        lm.receiveShadow = this.shadowsEnabled && showLandscape;
      }
    }
    this.landscapeRootGroup.visible = !isMinimal && this.layerToggles.landscaping;

    for (const entry of this.towers.values()) {
      entry.uniforms.uGlazingDetail.value = facadeVal;
      entry.mesh.castShadow = this.shadowsEnabled && entry.mesh.visible;
      entry.mesh.receiveShadow = this.shadowsEnabled;
      entry.frameMesh.castShadow = this.shadowsEnabled && entry.frameMesh.visible;
      entry.frameMesh.receiveShadow = this.shadowsEnabled;
    }
    if (this.selectionMesh) {
      this.selectionMesh.receiveShadow = this.shadowsEnabled;
    }

    if (shadowsChanged && this.renderer) {
      this.sun.castShadow = this.shadowsEnabled;
      this.sun.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
      this.renderer.shadowMap.enabled = this.shadowsEnabled;
      this.renderer.toneMapping = !isMinimal ? ACESFilmicToneMapping : NoToneMapping;
      this.renderer.toneMappingExposure = !isMinimal ? TONE_MAPPING_EXPOSURE : 1.0;
      if (this.shadowsEnabled) {
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
        this.lastFrustumKey = '';
        this.updateShadowFrustum(true);
        this.markShadowDirty();
      }
    }
    this.map?.triggerRepaint();
  }

  setSunTimeHours(hours: number): void {
    const clamped = Math.min(18, Math.max(6, hours));
    if (Math.abs(clamped - this.sunTimeHours) < 1e-3) return;
    this.sunTimeHours = clamped;
    const solar = computeMumbaiSolarPosition(clamped);
    this.sunDirection = computeSunDirection(solar.azimuthDeg, solar.elevationDeg);
    this.sun.color.set(solar.sunColorHex);
    this.sun.intensity = solar.directionalIntensity;
    this.hemisphere.intensity = solar.hemisphereIntensity;
    this.fog.color.set(this.mode === 'satellite' ? solar.satelliteFogColorHex : solar.fogColorHex);

    const shadowStudyBounds: BuildingBoundsMeters = this.towerMaxY > this.boundsMeters.maxY
      ? { ...this.boundsMeters, maxY: this.towerMaxY }
      : this.boundsMeters;
    const fit = computeShadowFrustum(shadowStudyBounds, null, this.sunDirection, this.shadowMapSize);
    this.applyShadowFrustum(fit);
    if (this.shadowsEnabled) {
      this.markShadowDirtyThrottled();
    }
    this.map?.triggerRepaint();
  }

  setMode(mode: SceneMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    const baseColor = MODE_BASE_COLORS[mode];
    const usePalette = mode !== 'massing';
    const isMinimal = this.qualityTier === 'minimal';
    const facadeVal = !isMinimal && this.layerToggles.facadeDetail && usePalette ? 1.0 : 0.0;
    const groundDetailVal = !isMinimal && this.layerToggles.groundShading && usePalette ? 1.0 : 0.0;
    const propColor = usePalette ? '#ffffff' : '#c8c2b6';
    for (const { mesh, material, facadeUniforms, propMaterial } of this.blocks.values()) {
      material.color.set(baseColor);
      applyGeometryColorPalette(mesh.geometry, usePalette);
      facadeUniforms.uFacadeDetail.value = facadeVal;
      propMaterial.color.set(propColor);
    }
    for (const bg of this.blockGrounds.values()) {
      bg.clearedUniforms.uDetail.value = groundDetailVal;
      bg.uncoveredUniforms.uDetail.value = groundDetailVal;
      bg.clearedMaterial.color.set(usePalette ? CLEARED_GROUND_COLOR : '#d9d5cb');
      bg.uncoveredMaterial.color.set(usePalette ? UNCOVERED_GROUND_COLOR : '#e1ddd3');
    }
    this.landscapeMaterial.color.set(usePalette ? '#ffffff' : '#c8c2b6');
    if (this.roadMaterial) {
      this.roadMaterial.color.set(ROAD_MODE_COLORS[mode]);
    }
    this.updateTowerMaterials();
    const solar = computeMumbaiSolarPosition(this.sunTimeHours);
    this.fog.color.set(mode === 'satellite' ? solar.satelliteFogColorHex : solar.fogColorHex);
    this.map?.triggerRepaint();
  }

  setClearedBlocks(ids: Iterable<string>, options?: { fadeMs?: number; activeIds?: Iterable<string> }): void {
    const fadeMs = Math.max(0, options?.fadeMs ?? 0);
    const nextCleared = new Set(ids);
    const nextActive = new Set(options?.activeIds ?? []);

    if (this.fadeHandle && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.fadeHandle);
      this.fadeHandle = 0;
    }

    let clearedChanged = nextCleared.size !== this.clearedSet.size;
    if (!clearedChanged) {
      for (const id of nextCleared) {
        if (!this.clearedSet.has(id)) {
          clearedChanged = true;
          break;
        }
      }
    }

    let shadowDirty = false;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const isMinimal = this.qualityTier === 'minimal';
    const propsAllowed = !isMinimal && this.layerToggles.roofProps;
    const landscapeAllowed = !isMinimal && this.layerToggles.landscaping;

    for (const [blockId, entry] of this.blocks) {
      if (!nextCleared.has(blockId)) {
        this.fading.delete(blockId);
        if (!entry.mesh.visible || (this.shadowsEnabled && !entry.mesh.castShadow)) {
          shadowDirty = true;
        }
        entry.mesh.visible = true;
        entry.mesh.castShadow = this.shadowsEnabled;
        entry.mesh.receiveShadow = this.shadowsEnabled;
        entry.material.opacity = 1;
        entry.material.transparent = false;
        entry.material.depthWrite = true;
        entry.propGroup.visible = propsAllowed;
        entry.propMaterial.opacity = 1;
        entry.propMaterial.transparent = false;
        entry.propMaterial.depthWrite = true;
        for (const pm of entry.propMeshes) {
          pm.castShadow = this.shadowsEnabled && propsAllowed;
          pm.receiveShadow = this.shadowsEnabled;
        }
      } else if (fadeMs > 0 && !this.clearedSet.has(blockId)) {
        this.fading.set(blockId, { startedAt: now, duration: fadeMs });
        entry.mesh.visible = true;
        entry.mesh.castShadow = this.shadowsEnabled;
        entry.material.opacity = 1;
        entry.material.transparent = true;
        entry.material.depthWrite = false;
        entry.propGroup.visible = propsAllowed;
        entry.propMaterial.opacity = 1;
        entry.propMaterial.transparent = true;
        entry.propMaterial.depthWrite = false;
        for (const pm of entry.propMeshes) {
          pm.castShadow = this.shadowsEnabled && propsAllowed;
        }
      } else {
        this.fading.delete(blockId);
        if (entry.mesh.visible || entry.mesh.castShadow) {
          shadowDirty = true;
        }
        entry.mesh.visible = false;
        entry.mesh.castShadow = false;
        entry.material.opacity = 1;
        entry.material.transparent = false;
        entry.material.depthWrite = true;
        entry.propGroup.visible = false;
        entry.propMaterial.opacity = 1;
        entry.propMaterial.transparent = false;
        entry.propMaterial.depthWrite = true;
        for (const pm of entry.propMeshes) {
          pm.castShadow = false;
        }
      }
    }

    this.clearedSet.clear();
    for (const id of nextCleared) {
      this.clearedSet.add(id);
    }
    this.activeBlockSet.clear();
    for (const id of nextActive) {
      this.activeBlockSet.add(id);
    }

    for (const [blockId, bg] of this.blockGrounds) {
      const isCleared = nextCleared.has(blockId);
      const isActive = nextActive.has(blockId);
      const targetPhase = isActive ? -1.0 : 1.0;
      const currentPhase = bg.clearedUniforms.uPhaseState.value;
      bg.clearedMesh.visible = isCleared;
      if (!isCleared || fadeMs <= 0 || typeof requestAnimationFrame !== 'function' || Math.abs(currentPhase - targetPhase) <= 1e-3) {
        bg.clearedUniforms.uPhaseState.value = targetPhase;
        this.phaseTweens.delete(blockId);
      } else {
        this.phaseTweens.set(blockId, {
          startedAt: now,
          duration: fadeMs,
          from: currentPhase,
          to: targetPhase,
        });
      }
      bg.uncoveredMesh.visible = !isCleared;
      const showLandscape = isCleared && !isActive && landscapeAllowed;
      bg.landscapeGroup.visible = showLandscape;
      for (const lm of bg.landscapeMeshes) {
        lm.castShadow = this.shadowsEnabled && showLandscape;
        lm.receiveShadow = this.shadowsEnabled && showLandscape;
      }
      if (isCleared) shadowDirty = true;
    }

    if (clearedChanged && this.groundAoTexture) {
      const aoStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const updated = bakeGroundAoMap(this.buildingFeatures, this.centroid, this.boundsMeters, {
        radiusM: GROUND_AO_RADIUS_M,
        strength: GROUND_AO_STRENGTH,
        maxDimPx: GROUND_AO_MAX_DIM_PX,
        clearedBlocks: this.clearedSet,
      });
      const dst = this.groundAoTexture.image.data as Uint8Array;
      if (dst.length === updated.rgba.length) {
        dst.set(updated.rgba);
        this.groundAoTexture.needsUpdate = true;
      }
      if (import.meta.env.DEV) {
        const aoMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - aoStart;
        console.info(`[three-buildings] rebuilt ground AO in ${aoMs.toFixed(1)} ms`);
      }
    }

    this.updateSelectionVisibility();
    if (shadowDirty) {
      this.markShadowDirty();
    }

    if ((this.fading.size > 0 || this.phaseTweens.size > 0) && typeof requestAnimationFrame === 'function') {
      const step = (tickNow: number) => {
        let fadeChangedShadow = false;
        for (const [blockId, fade] of [...this.fading]) {
          const entry = this.blocks.get(blockId);
          if (!entry) {
            this.fading.delete(blockId);
            continue;
          }
          const elapsed = Math.min(1, Math.max(0, (tickNow - fade.startedAt) / fade.duration));
          const nextOpacity = Math.max(0, 1 - elapsed * 1.55);
          if (elapsed >= 1 || nextOpacity <= 0) {
            entry.mesh.visible = false;
            if (entry.mesh.castShadow) fadeChangedShadow = true;
            entry.mesh.castShadow = false;
            entry.material.opacity = 1;
            entry.material.transparent = false;
            entry.material.depthWrite = true;
            entry.propGroup.visible = false;
            entry.propMaterial.opacity = 1;
            entry.propMaterial.transparent = false;
            entry.propMaterial.depthWrite = true;
            for (const pm of entry.propMeshes) {
              pm.castShadow = false;
            }
            this.fading.delete(blockId);
          } else {
            entry.material.opacity = nextOpacity;
            entry.propMaterial.opacity = nextOpacity;
            if (nextOpacity < 0.5 && entry.mesh.castShadow) {
              entry.mesh.castShadow = false;
              for (const pm of entry.propMeshes) {
                pm.castShadow = false;
              }
              fadeChangedShadow = true;
            }
          }
        }
        for (const [blockId, tween] of [...this.phaseTweens]) {
          const bg = this.blockGrounds.get(blockId);
          if (!bg) {
            this.phaseTweens.delete(blockId);
            continue;
          }
          const linear = Math.min(1, Math.max(0, (tickNow - tween.startedAt) / tween.duration));
          const eased = linear * linear * (3 - 2 * linear);
          bg.clearedUniforms.uPhaseState.value = tween.from + (tween.to - tween.from) * eased;
          if (linear >= 1) {
            bg.clearedUniforms.uPhaseState.value = tween.to;
            this.phaseTweens.delete(blockId);
          }
        }
        if (fadeChangedShadow) {
          this.markShadowDirty();
        }
        this.map?.triggerRepaint();
        if (this.fading.size > 0 || this.phaseTweens.size > 0) {
          this.fadeHandle = requestAnimationFrame(step);
        } else {
          this.fadeHandle = 0;
        }
      };
      this.fadeHandle = requestAnimationFrame(step);
    }

    this.map?.triggerRepaint();
  }

  setSelectedBuildingId(buildingId: string | null): void {
    const normalized = buildingId && buildingId.length > 0 ? buildingId : null;
    if (this.selectedBuildingId === normalized) return;
    this.selectedBuildingId = normalized;

    if (this.selectionMesh) {
      this.scene.remove(this.selectionMesh);
      this.selectionMesh.geometry.dispose();
      this.selectionMesh = null;
      this.selectedBlockId = null;
    }

    const feature = normalized ? this.featuresById.get(normalized) : undefined;
    if (feature) {
      const geometry = buildMergedBuildingGeometry([feature], this.centroid, false);
      if (geometry.getAttribute('position')?.count) {
        const mesh = new Mesh(geometry, this.selectionMaterial);
        mesh.frustumCulled = false;
        mesh.castShadow = false;
        mesh.receiveShadow = this.shadowsEnabled;
        mesh.renderOrder = 1;
        this.selectionMesh = mesh;
        const blockId = feature.properties?.block_id;
        this.selectedBlockId = typeof blockId === 'string' ? blockId : null;
        this.scene.add(mesh);
      } else {
        geometry.dispose();
      }
    }

    this.updateSelectionVisibility();
    this.map?.triggerRepaint();
  }

  private updateSelectionVisibility(): void {
    if (!this.selectionMesh) return;
    const blocked = this.selectedBlockId ? this.clearedSet.has(this.selectedBlockId) : false;
    this.selectionMesh.visible = this.visible && !blocked;
  }

  private markShadowDirty(): void {
    if (this.pendingShadowTimer && typeof clearTimeout === 'function') {
      clearTimeout(this.pendingShadowTimer);
      this.pendingShadowTimer = 0;
    }
    if (this.renderer && this.shadowsEnabled) {
      this.renderer.shadowMap.needsUpdate = true;
      this.lastShadowRebuildMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }
  }

  private markShadowDirtyThrottled(): void {
    if (!this.renderer || !this.shadowsEnabled) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = now - this.lastShadowRebuildMs;
    if (elapsed >= SHADOW_PROGRESS_THROTTLE_MS) {
      this.markShadowDirty();
    } else if (!this.pendingShadowTimer && typeof setTimeout === 'function') {
      this.pendingShadowTimer = window.setTimeout(() => {
        this.pendingShadowTimer = 0;
        this.markShadowDirty();
        this.map?.triggerRepaint();
      }, SHADOW_PROGRESS_THROTTLE_MS - elapsed);
    }
  }

  private applyShadowFrustum(fit: ShadowFrustumFit): boolean {
    const key = [
      fit.left.toFixed(2),
      fit.right.toFixed(2),
      fit.top.toFixed(2),
      fit.bottom.toFixed(2),
      fit.lightPosition[0].toFixed(2),
      fit.lightPosition[2].toFixed(2),
    ].join('|');
    if (key === this.lastFrustumKey) return false;
    this.lastFrustumKey = key;

    this.sun.target.position.set(fit.target[0], fit.target[1], fit.target[2]);
    this.sun.position.set(fit.lightPosition[0], fit.lightPosition[1], fit.lightPosition[2]);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();

    const cam = this.sun.shadow.camera;
    cam.left = fit.left;
    cam.right = fit.right;
    cam.top = fit.top;
    cam.bottom = fit.bottom;
    cam.near = fit.near;
    cam.far = fit.far;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return true;
  }

  private updateShadowFrustum(force = false): void {
    if (!this.shadowsEnabled || !this.map) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (!force && now - this.lastFrustumUpdateMs < MOVE_FRUSTUM_THROTTLE_MS) return;
    this.lastFrustumUpdateMs = now;

    const bounds = this.map.getBounds();
    const sw = projectLonLatToMeters(bounds.getWest(), bounds.getSouth(), this.centroid);
    const ne = projectLonLatToMeters(bounds.getEast(), bounds.getNorth(), this.centroid);
    const visibleGround: GroundBoundsMeters = {
      minX: Math.min(sw.x, ne.x),
      maxX: Math.max(sw.x, ne.x),
      minZ: Math.min(-sw.y, -ne.y),
      maxZ: Math.max(-sw.y, -ne.y),
    };

    const shadowStudyBounds: BuildingBoundsMeters = this.towerMaxY > this.boundsMeters.maxY
      ? { ...this.boundsMeters, maxY: this.towerMaxY }
      : this.boundsMeters;
    const fit = computeShadowFrustum(shadowStudyBounds, visibleGround, this.sunDirection, this.shadowMapSize);
    if (this.applyShadowFrustum(fit) || force) {
      this.markShadowDirty();
    }
  }

  private handleRuntimeError(err: unknown): void {
    if (this.runtimeErrorReported) return;
    this.runtimeErrorReported = true;
    console.warn('[three-buildings] WebGL runtime error, switching to MapLibre fallback:', err);
    this.callbacks.onRuntimeError?.(err);
  }

  private restartAutoQualityWindow(): void {
    if (this.explicitQualityParam || this.qualityTier === 'minimal') return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.autoQualityWindowEnd = now + 3000;
    this.autoQualitySamples = [];
    this.autoQualityPrevFrameMs = 0;
  }

  private sampleAutoQuality(nowMs: number): void {
    if (this.explicitQualityParam || this.qualityTier === 'minimal' || this.autoQualityWindowEnd <= 0) return;
    if (this.autoQualityPrevFrameMs > 0) {
      const dt = nowMs - this.autoQualityPrevFrameMs;
      if (dt > 0 && dt < 250) {
        this.autoQualitySamples.push(dt);
      }
    }
    this.autoQualityPrevFrameMs = nowMs;
    if (nowMs < this.autoQualityWindowEnd) return;

    const samples = this.autoQualitySamples;
    this.autoQualityWindowEnd = 0;
    this.autoQualitySamples = [];
    this.autoQualityPrevFrameMs = 0;
    if (samples.length < 12) return;

    const sorted = [...samples].sort((a, b) => a - b);
    const p95Ms = sorted[Math.floor((sorted.length - 1) * 0.95)];
    const step = evaluateAutoQualityStep(this.qualityTier, p95Ms, this.explicitQualityParam);
    if (step) {
      this.applyQualityTier(step.nextTier);
      this.callbacks.onAutoQuality?.(step.nextTier, step.message);
    }
  }

  private precompileShaders(): number {
    if (!this.renderer || this.qualityTier === 'minimal') return 0;
    const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    if (searchParams?.has('noprecompile')) return 0;

    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    // Temporarily ensure all ground/props/landscape/tower shader variants exist during compile
    const savedGroundVis = new Map<string, { cleared: boolean; uncovered: boolean; landscape: boolean }>();
    for (const [id, bg] of this.blockGrounds) {
      savedGroundVis.set(id, {
        cleared: bg.clearedMesh.visible,
        uncovered: bg.uncoveredMesh.visible,
        landscape: bg.landscapeGroup.visible,
      });
      bg.clearedMesh.visible = true;
      bg.uncoveredMesh.visible = true;
      bg.landscapeGroup.visible = this.layerToggles.landscaping;
    }
    const savedTowerVis = new Map<string, { mesh: boolean; frame: boolean }>();
    for (const [id, entry] of this.towers) {
      savedTowerVis.set(id, { mesh: entry.mesh.visible, frame: entry.frameMesh.visible });
      entry.mesh.visible = true;
      entry.frameMesh.visible = true;
    }

    this.renderer.compile(this.scene, this.camera);

    for (const [id, bg] of this.blockGrounds) {
      const s = savedGroundVis.get(id);
      if (s) {
        bg.clearedMesh.visible = s.cleared;
        bg.uncoveredMesh.visible = s.uncovered;
        bg.landscapeGroup.visible = s.landscape;
      }
    }
    for (const [id, entry] of this.towers) {
      const s = savedTowerVis.get(id);
      if (s) {
        entry.mesh.visible = s.mesh;
        entry.frameMesh.visible = s.frame;
      }
    }

    return (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
  }

  onAdd(map: MapInstance, gl: WebGL2RenderingContext): void {
    try {
      this.map = map;
      const canvas = map.getCanvas();
      this.renderer = new WebGLRenderer({
        canvas,
        context: gl,
        antialias: true,
      });
      this.renderer.autoClear = false;
      this.renderer.outputColorSpace = SRGBColorSpace;
      this.lastCanvasWidth = gl.drawingBufferWidth || 0;
      this.lastCanvasHeight = gl.drawingBufferHeight || 0;

      if (this.shadowsEnabled) {
        const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const overrideSize = Number(searchParams?.get('shadowsize') ?? 0);
        const maxTex = this.renderer.capabilities.maxTextureSize || 2048;
        const requested = overrideSize === 2048 || overrideSize === 4096
          ? overrideSize
          : (this.qualityTier === 'high_4096' ? 4096 : DEFAULT_SHADOW_MAP_SIZE);
        this.shadowMapSize = Math.min(maxTex, requested);
        this.sun.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
        this.renderer.toneMapping = ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE;
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = PCFShadowMap;
        this.renderer.shadowMap.autoUpdate = false;
        this.lastFrustumKey = '';
        this.updateShadowFrustum(true);
        this.renderer.shadowMap.needsUpdate = true;
      } else {
        this.renderer.toneMapping = this.qualityTier !== 'minimal' ? ACESFilmicToneMapping : NoToneMapping;
        this.renderer.toneMappingExposure = this.qualityTier !== 'minimal' ? TONE_MAPPING_EXPOSURE : 1.0;
        this.renderer.shadowMap.enabled = false;
      }

      this.onMoveFrustum = () => this.updateShadowFrustum(false);
      this.onMoveEndFrustum = () => this.updateShadowFrustum(true);
      map.on('move', this.onMoveFrustum);
      map.on('moveend', this.onMoveEndFrustum);

      this.onResizeHandler = () => {
        const prevArea = this.lastCanvasWidth * this.lastCanvasHeight;
        const nextArea = gl.drawingBufferWidth * gl.drawingBufferHeight;
        if (prevArea > 0 && Math.abs(nextArea - prevArea) / prevArea > 0.25) {
          this.restartAutoQualityWindow();
        }
        this.lastCanvasWidth = gl.drawingBufferWidth || 0;
        this.lastCanvasHeight = gl.drawingBufferHeight || 0;
      };
      map.on('resize', this.onResizeHandler);

      if (canvas && typeof canvas.addEventListener === 'function') {
        this.onContextLostHandler = (e: Event) => {
          e.preventDefault();
          this.contextLost = true;
        };
        this.onContextRestoredHandler = () => {
          this.contextLost = false;
          if (this.shadowsEnabled && this.renderer) {
            this.sun.shadow.map?.dispose();
            this.sun.shadow.map = null;
            this.renderer.shadowMap.needsUpdate = true;
          }
          this.map?.triggerRepaint();
        };
        canvas.addEventListener('webglcontextlost', this.onContextLostHandler);
        canvas.addEventListener('webglcontextrestored', this.onContextRestoredHandler);
      }

      if (import.meta.env.DEV) {
        this.devOnMoveEnd = () => {
          this.devLastMoveFrameMs = 0;
          if (this.devOrbitSamples.length >= 3) {
            const sorted = [...this.devOrbitSamples].sort((a, b) => a - b);
            const mean = sorted.reduce((sum, v) => sum + v, 0) / sorted.length;
            const p95 = sorted[Math.floor((sorted.length - 1) * 0.95)];
            const max = sorted[sorted.length - 1];
            const info = this.renderer?.info.render;
            console.info(
              `[three-buildings] orbit frame mean=${mean.toFixed(2)} ms p95=${p95.toFixed(2)} ms max=${max.toFixed(2)} ms ` +
              `(${sorted.length} frames, shadows=${this.shadowsEnabled}, shadowMap=${this.shadowsEnabled ? this.shadowMapSize : 0}, ` +
              `calls=${info?.calls ?? 0}, tris=${info?.triangles ?? 0})`,
            );
          }
          this.devOrbitSamples = [];
        };
        map.on('moveend', this.devOnMoveEnd);
      }

      const compileMs = this.precompileShaders();
      if (import.meta.env.DEV) {
        console.info(`[three-buildings] shader precompile finished in ${compileMs.toFixed(1)} ms`);
      }
      this.restartAutoQualityWindow();
      this.callbacks.onReady?.({ compileMs });
    } catch (err) {
      this.handleRuntimeError(err);
    }
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    const anyVisible = this.visible || this.anyTowerVisible || (this.roadsVisible && this.roadMesh !== null);
    if (!this.renderer || !anyVisible || this.contextLost || this.runtimeErrorReported) return;

    const frameStartMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    this.sampleAutoQuality(frameStartMs);

    if (import.meta.env.DEV && this.map?.isMoving()) {
      if (this.devLastMoveFrameMs > 0 && this.devOrbitSamples.length < 1000) {
        this.devOrbitSamples.push(frameStartMs - this.devLastMoveFrameMs);
      }
      this.devLastMoveFrameMs = frameStartMs;
    }

    try {
      this.tmpMain.fromArray(options.defaultProjectionData.mainMatrix);
      this.tmpMvp.multiplyMatrices(this.tmpMain, this.modelToMercator);
      this.tmpProj.fromArray(options.projectionMatrix);

      const projDet = this.tmpProj.determinant();
      let decomposed = false;
      if (Math.abs(projDet) > 1e-12) {
        this.tmpInvProj.copy(this.tmpProj).invert();
        this.tmpView.multiplyMatrices(this.tmpInvProj, this.tmpMvp);
        const scaleV = Math.hypot(
          this.tmpView.elements[0],
          this.tmpView.elements[1],
          this.tmpView.elements[2],
        );
        if (scaleV > 0 && this.tmpView.elements[14] < 0) {
          this.tmpInvScale.makeScale(1 / scaleV, 1 / scaleV, 1 / scaleV);
          this.tmpScale.makeScale(scaleV, scaleV, scaleV);
          this.camera.matrixWorldInverse.multiplyMatrices(this.tmpInvScale, this.tmpView);
          this.camera.matrixWorld.copy(this.camera.matrixWorldInverse).invert();
          this.camera.projectionMatrix.multiplyMatrices(this.tmpProj, this.tmpScale);
          decomposed = true;
        }
      }

      if (!decomposed) {
        this.camera.matrixWorldInverse.identity();
        this.camera.matrixWorld.identity();
        this.camera.projectionMatrix.copy(this.tmpMvp);
      }

      const isMinimal = this.qualityTier === 'minimal';
      const propsEnabled = !isMinimal && this.layerToggles.roofProps && this.sharedPropGeometries !== null;
      const landscapeEnabled = !isMinimal && this.layerToggles.landscaping && this.sharedLandscapeGeometries !== null;

      if (decomposed && (this.sharedPropGeometries || this.sharedLandscapeGeometries)) {
        const camX = this.camera.matrixWorld.elements[12];
        const camY = this.camera.matrixWorld.elements[13];
        const camZ = this.camera.matrixWorld.elements[14];
        let anyBlockPropsVisible = false;
        for (const entry of this.blocks.values()) {
          if (entry.propMeshes.length === 0) continue;
          const blockDist = Math.hypot(camX - entry.centerX, camY, camZ - entry.centerZ);
          const withinDist = propsEnabled && blockDist <= PROP_CULL_DISTANCE_M;
          for (const pm of entry.propMeshes) {
            pm.visible = withinDist;
          }
          if (withinDist && entry.propGroup.visible) {
            anyBlockPropsVisible = true;
          }
        }
        this.propsRootGroup.visible = propsEnabled && this.visible && anyBlockPropsVisible;

        let anyLandscapeVisible = false;
        for (const bg of this.blockGrounds.values()) {
          if (bg.landscapeMeshes.length === 0) continue;
          const dist = Math.hypot(camX - bg.polygon.centerX, camY, camZ - bg.polygon.centerZ);
          const withinDist = landscapeEnabled && dist <= PROP_CULL_DISTANCE_M;
          for (const lm of bg.landscapeMeshes) {
            lm.visible = withinDist;
          }
          if (withinDist && bg.landscapeGroup.visible) {
            anyLandscapeVisible = true;
          }
        }
        this.landscapeRootGroup.visible = landscapeEnabled && anyLandscapeVisible;
      } else {
        if (this.sharedPropGeometries) {
          this.propsRootGroup.visible = propsEnabled && this.visible;
        }
        this.landscapeRootGroup.visible = landscapeEnabled;
      }

      this.renderer.resetState();
      this.renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      this.renderer.render(this.scene, this.camera);

      if (import.meta.env.DEV) {
        this.devRenderCount += 1;
        if (!this.devLoggedInitialRender) {
          this.devLoggedInitialRender = true;
          const firstFrameMs = performance.now() - frameStartMs;
          const info = this.renderer.info.render;
          console.info(
            `[three-buildings] renderer.info shadows=${this.shadowsEnabled} shadowMapSize=${this.shadowsEnabled ? this.shadowMapSize : 0} ` +
            `ao=${this.groundAoEnabled} roads=${this.roadMesh !== null} calls=${info.calls} triangles=${info.triangles} pixelRatio=${this.renderer.getPixelRatio()} firstFrame=${firstFrameMs.toFixed(1)} ms`,
          );
        }
        if (!this.devBenchDone && !this.devGpuBenchRunning && this.devRenderCount === 4 && new URLSearchParams(window.location.search).has('bench')) {
          this.devBenchDone = true;
          this.devGpuBenchRunning = true;
          void this.runGpuBenchmark(gl);
        }
        if (!this.devBenchDone && !this.devGpuBenchRunning && this.devRenderCount === 4 && new URLSearchParams(window.location.search).has('memcheck')) {
          this.devBenchDone = true;
          this.runDevMemoryLeakCheck(gl, options);
        }
      }
    } catch (err) {
      this.handleRuntimeError(err);
    }
  }

  private runDevMemoryLeakCheck(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    if (!this.map) return;
    const snapshots: Array<{ cycle: number; mounted: unknown; disposed: unknown }> = [];
    for (let cycle = 1; cycle <= 10; cycle += 1) {
      const temp = new BuildingsLayer(this.buildingFeatures, 'construction', true);
      temp.onAdd(this.map, gl);
      temp.render(gl, options);
      const mounted = { ...(temp.getMemoryInfo() ?? {}) };
      temp.onRemove();
      const disposed = {
        blocks: temp.getBlockCount(),
        towers: temp.getTowerCount(),
        rendererCleared: temp.getMemoryInfo() === null,
      };
      if (cycle === 1 || cycle === 10) {
        snapshots.push({ cycle, mounted, disposed });
      }
    }
    const postSelf = this.getMemoryInfo();
    console.info(
      `[three-buildings] MEM_CHECK_10_CYCLES snapshots=${JSON.stringify(snapshots)} activeRenderer=${JSON.stringify(postSelf)}`,
    );
  }

  private async runGpuBenchmark(gl: WebGL2RenderingContext): Promise<void> {
    if (!this.renderer) return;
    interface DisjointTimerExt {
      GPU_DISJOINT_EXT: number;
      TIME_ELAPSED_EXT: number;
    }
    const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') as DisjointTimerExt | null;

    // Ensure all 15 blocks + all Standard concept towers are loaded & visible for full Step 6 benchmark.
    let addedTempTowers = false;
    if (this.towers.size === 0 && typeof fetch === 'function') {
      try {
        const res = await fetch('/data/processed/dharavi/digital_twin.json');
        if (res.ok) {
          const catalog = await res.json() as TwinCatalog;
          const features = catalog.layouts
            .filter((l) => l.configuration_id === 'Standard')
            .flatMap((l) => l.features);
          if (features.length > 0) {
            this.setProposedTowers(features);
            addedTempTowers = true;
          }
        }
      } catch {
        // ignore fetch failure during bench
      }
    }

    const savedCleared = new Set(this.clearedSet);
    const savedActive = new Set(this.activeBlockSet);
    const savedProgress = new Map(this.cachedTowerProgress);
    const savedMode = this.mode;
    const savedPropsRootVisible = this.propsRootGroup.visible;

    const rehabBlockIds = new Set<string>();
    for (const t of this.towers.values()) {
      rehabBlockIds.add(t.built.geometryId || t.built.blockId);
    }

    this.setClearedBlocks(rehabBlockIds, { fadeMs: 0 });
    this.setMode('construction');
    if (this.towers.size > 0) {
      const fullProgress = new Map<string, number>();
      for (const id of this.towers.keys()) fullProgress.set(id, 1);
      this.setProposedProgress(fullProgress, false);
    }

    const runPass = async (
      label: string,
      opts: { shadows: boolean; detail: boolean; ao: boolean; props: boolean; toneMapping: boolean },
    ) => {
      if (!this.renderer) return;
      this.renderer.shadowMap.enabled = opts.shadows;
      this.sun.castShadow = opts.shadows;
      if (this.groundAoMesh) this.groundAoMesh.visible = opts.ao && this.groundAoEnabled;
      this.groundReceiver.visible = opts.shadows;
      this.propsRootGroup.visible = opts.props && Boolean(this.sharedPropGeometries);
      this.landscapeRootGroup.visible = opts.props && Boolean(this.sharedLandscapeGeometries);
      for (const entry of this.blocks.values()) {
        entry.facadeUniforms.uFacadeDetail.value = opts.detail ? 1.0 : 0.0;
        entry.mesh.castShadow = opts.shadows;
        entry.mesh.receiveShadow = opts.shadows;
        for (const pm of entry.propMeshes) {
          pm.visible = opts.props;
          pm.castShadow = opts.shadows;
        }
      }
      for (const [blockId, bg] of this.blockGrounds) {
        bg.clearedUniforms.uDetail.value = opts.detail ? 1.0 : 0.0;
        bg.uncoveredUniforms.uDetail.value = opts.detail ? 1.0 : 0.0;
        bg.clearedMesh.receiveShadow = opts.shadows;
        bg.uncoveredMesh.receiveShadow = opts.shadows;
        const isCleared = this.clearedSet.has(blockId);
        bg.landscapeGroup.visible = opts.props && isCleared;
        for (const lm of bg.landscapeMeshes) {
          lm.visible = opts.props;
          lm.castShadow = opts.shadows;
          lm.receiveShadow = opts.shadows;
        }
      }
      for (const entry of this.towers.values()) {
        entry.uniforms.uGlazingDetail.value = opts.detail ? 1.0 : 0.0;
        entry.mesh.castShadow = opts.shadows;
        entry.mesh.receiveShadow = opts.shadows;
      }
      this.renderer.toneMapping = opts.toneMapping ? ACESFilmicToneMapping : NoToneMapping;
      this.renderer.toneMappingExposure = opts.toneMapping ? TONE_MAPPING_EXPOSURE : 1.0;
      if (opts.shadows) this.renderer.shadowMap.needsUpdate = true;

      // Measure shader compile / warmup frames separately (excluded from 300-frame mean)
      const compileT0 = performance.now();
      for (let w = 0; w < 4; w += 1) {
        this.renderer.resetState();
        this.renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        this.renderer.render(this.scene, this.camera);
        gl.finish();
      }
      const shaderCompileMs = performance.now() - compileT0;
      const renderInfo = this.renderer.info.render;
      const calls = renderInfo.calls;
      const tris = renderInfo.triangles;

      const queries: WebGLQuery[] = [];
      const cpuTimes: number[] = [];
      const frames = 300;
      const batchSize = 5;

      for (let start = 0; start < frames; start += batchSize) {
        const end = Math.min(frames, start + batchSize);
        for (let i = start; i < end; i += 1) {
          const query = timerExt ? gl.createQuery() : null;
          if (query && timerExt) {
            gl.beginQuery(timerExt.TIME_ELAPSED_EXT, query);
          }
          const c0 = performance.now();
          this.renderer.resetState();
          this.renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
          this.renderer.render(this.scene, this.camera);
          cpuTimes.push(performance.now() - c0);
          if (query && timerExt) {
            gl.endQuery(timerExt.TIME_ELAPSED_EXT);
            queries.push(query);
          }
        }
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      let gpuSummary = 'gpu_mean=unavailable gpu_p95=unavailable';
      if (timerExt && queries.length > 0) {
        const deadline = performance.now() + 2500;
        while (performance.now() < deadline) {
          const last = queries[queries.length - 1];
          if (gl.getQueryParameter(last, gl.QUERY_RESULT_AVAILABLE)) break;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        }
        const disjoint = Boolean(gl.getParameter(timerExt.GPU_DISJOINT_EXT));
        const gpuMs: number[] = [];
        for (const q of queries) {
          const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
          if (avail && !disjoint) {
            const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
            gpuMs.push(ns / 1e6);
          }
          gl.deleteQuery(q);
        }
        if (gpuMs.length >= 10) {
          const sortedGpu = [...gpuMs].sort((a, b) => a - b);
          const meanGpu = gpuMs.reduce((s, v) => s + v, 0) / gpuMs.length;
          const p95Gpu = sortedGpu[Math.floor((sortedGpu.length - 1) * 0.95)];
          gpuSummary = `gpu_mean=${meanGpu.toFixed(3)} ms gpu_p95=${p95Gpu.toFixed(3)} ms (valid=${gpuMs.length}/${frames})`;
        } else {
          gpuSummary = `gpu_mean=unavailable gpu_p95=unavailable (disjoint=${disjoint}, avail=${gpuMs.length})`;
        }
      }

      const sortedCpu = [...cpuTimes].sort((a, b) => a - b);
      const meanCpu = cpuTimes.reduce((s, v) => s + v, 0) / cpuTimes.length;
      const p95Cpu = sortedCpu[Math.floor((sortedCpu.length - 1) * 0.95)];

      console.info(
        `[three-buildings] GPU_BENCH [${label}] 300 frames: ${gpuSummary} | cpu_mean=${meanCpu.toFixed(3)} ms cpu_p95=${p95Cpu.toFixed(3)} ms | ` +
        `shaderCompile=${shaderCompileMs.toFixed(1)} ms | calls=${calls} tris=${tris} blocks=${this.blocks.size} towers=${this.towers.size} props=${JSON.stringify(this.propCounts)} landscape=${JSON.stringify(this.landscapeCounts)}`,
      );
    };

    try {
      // Pass 1: all-blocks-existing view (0 cleared blocks, towers hidden)
      this.setClearedBlocks([], { fadeMs: 0 });
      if (this.towers.size > 0) {
        const zeroProgress = new Map<string, number>();
        for (const id of this.towers.keys()) zeroProgress.set(id, 0);
        this.setProposedProgress(zeroProgress, false);
      }
      await runPass('existing_all_15', { shadows: this.shadowsEnabled, detail: true, ao: true, props: true, toneMapping: true });

      // Pass 2: Final view (rehab blocks cleared, completed towers visible)
      this.setClearedBlocks(rehabBlockIds, { fadeMs: 0 });
      if (this.towers.size > 0) {
        const fullProgress = new Map<string, number>();
        for (const id of this.towers.keys()) fullProgress.set(id, 1);
        this.setProposedProgress(fullProgress, false);
      }
      await runPass('final_view', { shadows: this.shadowsEnabled, detail: true, ao: true, props: true, toneMapping: true });
      await runPass('shadows_off', { shadows: false, detail: true, ao: true, props: true, toneMapping: true });
      await runPass('quality_low', { shadows: false, detail: false, ao: false, props: false, toneMapping: false });
      console.info(`[three-buildings] GPU_BENCH_DONE timerExt=${Boolean(timerExt)}`);
    } finally {
      if (this.renderer) {
        this.renderer.shadowMap.enabled = this.shadowsEnabled;
        this.sun.castShadow = this.shadowsEnabled;
        const isMinimal = this.qualityTier === 'minimal';
        this.renderer.toneMapping = !isMinimal ? ACESFilmicToneMapping : NoToneMapping;
        this.renderer.toneMappingExposure = !isMinimal ? TONE_MAPPING_EXPOSURE : 1.0;
      }
      this.propsRootGroup.visible = savedPropsRootVisible;
      if (this.groundAoMesh) this.groundAoMesh.visible = this.groundAoEnabled && this.visible;
      if (addedTempTowers) {
        this.disposeTowers();
      } else {
        this.setProposedProgress(savedProgress, false);
      }
      this.setClearedBlocks(savedCleared, { fadeMs: 0, activeIds: savedActive });
      this.setMode(savedMode);
      this.devGpuBenchRunning = false;
      this.map?.triggerRepaint();
    }
  }

  onRemove(): void {
    this.dispose();
  }

  dispose(): void {
    if (this.fadeHandle && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.fadeHandle);
      this.fadeHandle = 0;
    }
    if (this.pendingShadowTimer && typeof clearTimeout === 'function') {
      clearTimeout(this.pendingShadowTimer);
      this.pendingShadowTimer = 0;
    }
    this.fading.clear();
    this.phaseTweens.clear();
    this.disposeTowers();
    this.towerFrameMaterial.dispose();

    for (const bg of this.blockGrounds.values()) {
      bg.clearedMesh.geometry.dispose();
      bg.clearedMaterial.dispose();
      bg.uncoveredMesh.geometry.dispose();
      bg.uncoveredMaterial.dispose();
      for (const lm of bg.landscapeMeshes) {
        lm.dispose();
      }
    }
    this.blockGrounds.clear();
    if (this.sharedLandscapeGeometries) {
      this.sharedLandscapeGeometries.tree.dispose();
      this.sharedLandscapeGeometries.shrub.dispose();
    }
    this.landscapeMaterial.dispose();

    for (const { mesh, material, propMaterial } of this.blocks.values()) {
      mesh.geometry.dispose();
      material.dispose();
      propMaterial.dispose();
    }
    this.blocks.clear();
    if (this.sharedPropGeometries) {
      this.sharedPropGeometries.waterTank.dispose();
      this.sharedPropGeometries.ventPipe.dispose();
      this.sharedPropGeometries.antennaDish.dispose();
    }

    if (this.selectionMesh) {
      this.selectionMesh.geometry.dispose();
      this.selectionMesh = null;
    }
    this.selectionMaterial.dispose();
    this.groundReceiver.geometry.dispose();
    this.groundMaterial.dispose();
    this.groundAoMesh?.geometry.dispose();
    this.groundAoMaterial?.dispose();
    this.groundAoTexture?.dispose();
    this.roadMesh?.geometry.dispose();
    this.roadMaterial?.dispose();
    this.sun.shadow.map?.dispose();

    if (this.map) {
      if (this.onMoveFrustum) this.map.off('move', this.onMoveFrustum);
      if (this.onMoveEndFrustum) this.map.off('moveend', this.onMoveEndFrustum);
      if (this.onResizeHandler) this.map.off('resize', this.onResizeHandler);
      if (this.devOnMoveEnd) this.map.off('moveend', this.devOnMoveEnd);
      const canvas = typeof this.map.getCanvas === 'function' ? this.map.getCanvas() : null;
      if (canvas && typeof canvas.removeEventListener === 'function') {
        if (this.onContextLostHandler) canvas.removeEventListener('webglcontextlost', this.onContextLostHandler);
        if (this.onContextRestoredHandler) canvas.removeEventListener('webglcontextrestored', this.onContextRestoredHandler);
      }
    }
    this.onMoveFrustum = null;
    this.onMoveEndFrustum = null;
    this.onResizeHandler = null;
    this.onContextLostHandler = null;
    this.onContextRestoredHandler = null;
    this.devOnMoveEnd = null;

    this.renderer?.dispose();
    this.renderer = null;
    this.map = null;
  }
}
