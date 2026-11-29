import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import ProjectsApp from './redevelopment/ProjectsApp';
import 'maplibre-gl/dist/maplibre-gl.css';
import './styles/workspace.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).has('legacy') ? <App /> : <ProjectsApp />}
  </React.StrictMode>
);
