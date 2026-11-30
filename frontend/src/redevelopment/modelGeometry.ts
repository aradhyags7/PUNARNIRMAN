import type { MultiPolygon } from 'geojson';
import type { Boundary, Point, Prepared } from './contracts';

const metresPerDegree = 111_320;
const floorHeight = 3.2;
export const roofDepth = .24;

export function architecturalGeometry(geometry: Boundary, height: number) {
  const facade: { geometry: MultiPolygon; base: number; height: number }[] = [];
  if (geometry.type !== 'Polygon' || geometry.coordinates.length !== 1 || geometry.coordinates[0].length !== 5) {
    return { body: geometry, facade };
  }
  const [origin, east, corner, north] = geometry.coordinates[0];
  const longitudeScale = metresPerDegree * Math.cos(origin[1] * Math.PI / 180);
  const local = (point: number[]) => [(point[0] - origin[0]) * longitudeScale, (point[1] - origin[1]) * metresPerDegree];
  const u = local(east), v = local(north), far = local(corner);
  const width = Math.hypot(...u), length = Math.hypot(...v);
  if (Math.min(width, length) < 6 || Math.abs((u[0] * v[0] + u[1] * v[1]) / (width * length)) > .04 ||
      Math.hypot(far[0] - u[0] - v[0], far[1] - u[1] - v[1]) > .08) {
    return { body: geometry, facade };
  }
  function at(x: number, y: number): Point {
    return [origin[0] + (x / width * u[0] + y / length * v[0]) / longitudeScale,
      origin[1] + (x / width * u[1] + y / length * v[1]) / metresPerDegree];
  }
  function rectangle(left: number, bottom: number, right: number, top: number) {
    return [at(left, bottom), at(right, bottom), at(right, top), at(left, top), at(left, bottom)];
  }
  const panels: Point[][][] = [];
  for (const [along, across, horizontal] of [[width, length, true], [length, width, false]] as const) {
    const columns = Math.min(10, Math.max(2, Math.floor((along - 1.2) / 2.8)));
    const bay = (along - 1.2) / columns;
    for (let index = 0; index < columns; index++) {
      const start = .6 + bay * (index + .17), end = .6 + bay * (index + .83);
      for (const [low, high] of [[.12, .43], [across - .43, across - .12]]) {
        panels.push([horizontal ? rectangle(start, low, end, high) : rectangle(low, start, high, end)]);
      }
    }
  }
  for (let floor = 0; floor * floorHeight + 2.7 <= height; floor++) {
    facade.push({ geometry: { type: 'MultiPolygon', coordinates: panels }, base: floor * floorHeight + 1.22,
      height: floor * floorHeight + 2.64 });
  }
  const body: Boundary = { type: 'Polygon', coordinates: [rectangle(.38, .38, width - .38, length - .38)] };
  return { body, facade };
}

export function previewOptions(prepared: Prepared, siteSelection: string) {
  const sites = prepared.scenario.sites.filter(site => site.eligible && site.configurations.length);
  const site = sites.find(site => site.id === siteSelection) ?? sites[0];
  return [
    ...prepared.blocks.flatMap(block => block.options.length ? [{ id: block.id, configuration: block.options[0], transit: false }] : []),
    ...(site ? [{ id: site.id, configuration: site.configurations[0].id, transit: true }] : []),
  ];
}
