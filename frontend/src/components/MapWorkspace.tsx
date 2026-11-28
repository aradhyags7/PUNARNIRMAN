import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { Map as MapInstance } from 'maplibre-gl';
import type { Theme } from '../hooks/useTheme';

const ROOT='/data/processed/dharavi';
const BG_BY_THEME: Record<Theme, string> = {
  light: '#EAE8E1',
  dark: '#171B19',
};

export default function MapWorkspace({ theme = 'light' }: { theme?: Theme }){
 const el=useRef<HTMLDivElement>(null); const map=useRef<MapInstance|null>(null); const [status,setStatus]=useState('Loading geographic assets');
 useEffect(()=>{ if(!el.current||map.current)return; const instance=new maplibregl.Map({container:el.current,center:[72.855,19.041],zoom:14,style:{version:8,sources:{},layers:[{id:'bg',type:'background',paint:{'background-color':BG_BY_THEME[theme]}}]}}); map.current=instance; instance.addControl(new maplibregl.NavigationControl({showCompass:false}),'top-right');
 instance.on('load',async()=>{let loaded=0;let hasBuildings=false;let hasBlocks=false; try{const response=await fetch(ROOT+'/buildings.geojson');if(response.ok){const data=await response.json();instance.addSource('buildings',{type:'geojson',data});instance.addLayer({id:'footprints',type:'fill',source:'buildings',paint:{'fill-color':'#b7c4b6','fill-opacity':0.45,'fill-outline-color':'#e0e8df'}});hasBuildings=true;loaded++;}}catch{}
 try{const response=await fetch(ROOT+'/blocks.geojson');if(response.ok){const data=await response.json();instance.addSource('blocks',{type:'geojson',data});instance.addLayer({id:'blocks-fill',type:'fill',source:'blocks',paint:{'fill-color':'#7198d8','fill-opacity':0.12,'fill-outline-color':'#a8c6ff'}});hasBlocks=true;loaded++;}}catch{}
 try{const response=await fetch(ROOT+'/satellite_metadata.json');if(response.ok){const metadata=await response.json();if(metadata.image_path&&Array.isArray(metadata.coordinates)&&metadata.coordinates.length===4){instance.addSource('satellite',{type:'image',url:ROOT+'/'+String(metadata.image_path).split('/').pop(),coordinates:metadata.coordinates});instance.addLayer({id:'satellite-layer',type:'raster',source:'satellite',paint:{'raster-opacity':0.88}},hasBuildings?'footprints':hasBlocks?'blocks-fill':undefined);loaded++;}}}catch{}
 setStatus(loaded===3?'Satellite, building and block layers loaded':loaded?'Some geographic layers are available; missing layers are disclosed':'Processed Dharavi assets have not been published by the geospatial workstream yet.');});
 return()=>{instance.remove();map.current=null;};},[]);
 useEffect(()=>{if(!map.current||!map.current.getLayer('bg'))return;map.current.setPaintProperty('bg','background-color',BG_BY_THEME[theme]);},[theme]);
 return <section className="panel map-panel"><div className="panel-head"><div><small>GEOGRAPHIC WORKSPACE</small><h2>Dharavi study area</h2></div><span className="map-tag">EPSG:4326 · GeoJSON</span></div><div className="map-wrap"><div ref={el} className="map-canvas"/><div className="map-status" role="status">{status}</div></div><div className="map-legend"><span><i className="building-key"/>Building footprints</span><span><i className="block-key"/>Redevelopment blocks</span><small>Satellite imagery appears only when verified source assets are available.</small></div></section>;
}