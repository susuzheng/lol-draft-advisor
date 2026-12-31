import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { SubtitlePill } from './components/SubtitlePill';
import './styles.css';
import './coach.css';

// The subtitle pill is a separate click-through BrowserWindow loading `#/pill`.
// Branch BEFORE <App /> mounts so the pill never subscribes to LCU / LLM / coach state.
// Hash may carry a position query, e.g. `#/pill?pos=top-center`.
const isPillRoute = window.location.hash.startsWith('#/pill');
if (isPillRoute) {
  // `is-pill` (coach.css) makes the document transparent before first paint — no opaque flash.
  document.documentElement.classList.add('is-pill-route', 'is-pill');
  document.body.classList.add('is-pill-route');
}

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>{isPillRoute ? <SubtitlePill /> : <App />}</React.StrictMode>,
  );
}
