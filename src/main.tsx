import './lib/polyfills';
import React from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<{children: React.ReactNode}, ErrorBoundaryState> {
  state: ErrorBoundaryState = {error: null};

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {error};
  }

  componentDidCatch(error: Error): void {
    console.error('[ZenTV] Render failure:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: '48px',
            backgroundColor: '#121212',
            color: '#F4F1EA',
            fontFamily: 'sans-serif',
            height: '100%',
          }}
        >
          <h1 style={{color: '#D4AF37', fontSize: '24px', marginBottom: '12px'}}>
            ZenTV Startup Error
          </h1>
          <pre style={{whiteSpace: 'pre-wrap', fontSize: '15px', color: '#E05353'}}>
            {this.state.error.message || String(this.state.error)}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

function showFatalBootFallback(msg: string): void {
  const rootEl = document.getElementById('root');
  if (!rootEl || rootEl.childElementCount > 0) return;
  const box = document.createElement('div');
  box.setAttribute(
    'style',
    'padding:48px;background:#121212;color:#F4F1EA;font-family:sans-serif;height:100%;'
  );
  const title = document.createElement('h1');
  title.setAttribute('style', 'color:#D4AF37;font-size:24px;margin-bottom:12px;');
  title.textContent = 'ZenTV Boot Error';
  const pre = document.createElement('pre');
  pre.setAttribute('style', 'white-space:pre-wrap;font-size:15px;color:#E05353;');
  pre.textContent = msg;
  box.appendChild(title);
  box.appendChild(pre);
  rootEl.appendChild(box);
}

if (typeof window !== 'undefined') {
  window.addEventListener('error', (evt) => {
    showFatalBootFallback(evt.message || String(evt.error || 'Unknown script error'));
  });
  window.addEventListener('unhandledrejection', (evt) => {
    const reason = evt.reason;
    showFatalBootFallback(reason instanceof Error ? reason.message : String(reason || 'Unhandled rejection'));
  });
}

const rootEl = document.getElementById('root');
if (rootEl) {
  try {
    createRoot(rootEl).render(
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    );
  } catch (err) {
    showFatalBootFallback(err instanceof Error ? err.message : String(err));
  }
}
