export type SpatialLayerId =
  | 'boundary'
  | 'blocks'
  | 'buildings'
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
  attribution?: string;
  error?: string;
}

export interface SelectedFeature {
  layerId: 'blocks' | 'buildings';
  id: string;
  properties: Record<string, unknown>;
}

export interface SatelliteMetadata {
  image_path: string;
  coordinates: [[number, number], [number, number], [number, number], [number, number]];
  attribution?: string;
}

export interface MapViewportInfo {
  lng: number;
  lat: number;
  zoom: number;
  pitch: number;
  bearing: number;
}
