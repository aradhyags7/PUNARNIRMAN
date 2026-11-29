export type SpatialLayerId =
  | 'boundary'
  | 'blocks'
  | 'buildings'
  | 'proposed-massing'
  | 'roads'
  | 'satellite';

export type LayerLoadStatus = 'loading' | 'loaded' | 'unavailable' | 'invalid';

export type CameraPreset = 'top-down' | 'perspective';

export interface SpatialLayerState {
  id: SpatialLayerId;
  label: string;
  provenance: string;
  status: LayerLoadStatus;
  visible: boolean;
  featureCount?: number;
  heightCount?: number;
  attribution?: string;
  error?: string;
}

export interface SelectedFeature {
  layerId: 'blocks' | 'buildings' | 'proposed-massing';
  id: string;
  properties: Record<string, unknown>;
}

/**
 * Frontend-local integration contract for scenario-derived proposed massing.
 * Not an approved backend schema; adaptable to future canonical contracts.
 */
export interface ProposedMassingProperties {
  massing_id: string;
  height_m: number;
  base_height_m?: number;
  phase: string;
  status: string;
  evidence_class: string;
  [key: string]: unknown;
}

export interface SatelliteMetadata {
  image_path: string;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
  attribution?: string;
  acquisition_datetime?: string;
  source_resolution_m?: number;
}

export interface MapViewportInfo {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}
