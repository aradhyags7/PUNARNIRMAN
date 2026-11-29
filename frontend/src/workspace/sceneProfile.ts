import type { Map as MapInstance } from 'maplibre-gl';

const enabled = new URLSearchParams(window.location.search).has('profile');
let requestedPeriodAt: number | null = null;

export function markPeriodRequested() {
  if (enabled) requestedPeriodAt = performance.now();
}

export function profileEnabled() {
  return enabled;
}

function summarize(samples: number[]) {
  if (!samples.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const average = samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
  const rounded = (value: number) => Number(value.toFixed(2));
  const at = (quantile: number) => sorted[Math.floor((sorted.length - 1) * quantile)];
  return {
    samples: samples.length, meanMs: rounded(average), p50Ms: rounded(at(0.5)), p95Ms: rounded(at(0.95)),
    maxMs: rounded(at(1)), fps: rounded(1000 / average),
  };
}

export function startSceneProfile(map: MapInstance, output: HTMLOutputElement) {
  const cpu = navigator.hardwareConcurrency;
  const browser = navigator.userAgent;
  const context = map.getCanvas().getContext('webgl2');
  const info = context?.getExtension('WEBGL_debug_renderer_info');
  const renderer = info && context ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : null;
  const memory = () => {
    const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    return heap ? Math.round(heap.usedJSHeapSize / (1024 * 1024) * 10) / 10 : null;
  };
  const camera: number[] = [];
  const construction: number[] = [];
  const latency: number[] = [];
  const heapSamples: number[] = [];
  let firstIdleMs: number | null = null;
  let cameraFrame = 0;
  let constructionFrame = 0;
  let transitionUntil = 0;
  let updateAt: number | null = null;
  let lastPublished = 0;
  let timer = 0;

  function sample(values: number[], amount: number) {
    if (values.length < 2_000) values.push(amount);
  }

  function publish() {
    const heap = memory();
    if (heap !== null) sample(heapSamples, heap);
    lastPublished = performance.now();
    output.value = JSON.stringify({
      browser, renderer, logicalProcessors: cpu, firstIdleMs, camera: summarize(camera),
      construction: summarize(construction), timelineLatency: summarize(latency),
      jsHeapMiB: heap === null ? null : { first: heapSamples[0], latest: heap, peak: Math.max(...heapSamples) },
    });
  }

  function render() {
    const now = performance.now();
    const moving = map.isMoving();
    if (moving && cameraFrame) sample(camera, now - cameraFrame);
    cameraFrame = moving ? now : 0;
    if (now < transitionUntil) {
      if (constructionFrame) sample(construction, now - constructionFrame);
      constructionFrame = now;
    } else constructionFrame = 0;
    if (updateAt !== null) {
      sample(latency, now - updateAt);
      updateAt = null;
    }
    if (now - lastPublished > 200) publish();
  }

  const onIdle = () => {
    if (firstIdleMs === null) firstIdleMs = Math.round(performance.now());
    publish();
  };
  map.on('render', render);
  map.on('idle', onIdle);
  map.on('moveend', publish);
  publish();
  return {
    periodChange(animated: boolean, duration: number) {
      updateAt = requestedPeriodAt ?? performance.now();
      requestedPeriodAt = null;
      constructionFrame = 0;
      transitionUntil = animated ? performance.now() + duration : 0;
      map.triggerRepaint();
      window.clearTimeout(timer);
      timer = window.setTimeout(publish, duration + 75);
    },
    dispose() {
      window.clearTimeout(timer);
      map.off('render', render);
      map.off('idle', onIdle);
      map.off('moveend', publish);
    },
  };
}
