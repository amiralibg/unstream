import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
// Sets the theme on <html> before anything renders.
import './lib/theme.ts'
import { trackPageView, watchInstall } from './lib/analytics.ts'
import { isDesktop, signalAppReady } from './lib/desktop.ts'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
    },
  },
})

const isAdmin = window.location.pathname.startsWith('/admin')
const isDownload = !isAdmin && window.location.pathname.startsWith('/download')

const App = lazy(() => import('./App.tsx'))
const Admin = lazy(() => import('./admin/Admin.tsx'))
const DownloadPage = lazy(() => import('./components/DownloadPage.tsx'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={null}>
        {isAdmin ? <Admin /> : isDownload ? <DownloadPage /> : <App />}
      </Suspense>
    </QueryClientProvider>
  </StrictMode>,
)

if (isDesktop()) {
  // Wait for React to flush its first painted frame before swapping out the splash.
  requestAnimationFrame(() => requestAnimationFrame(() => signalAppReady()))
}

// Counting the owner checking their own numbers would be a way to lie to
// yourself, so the dashboard is left out.
if (!isAdmin && !isDesktop()) {
  trackPageView()
  watchInstall()
}

// PWA: register the service worker on web only (never on Desktop where the
// local sidecar already serves files over loopback).
if (import.meta.env.PROD && !isDesktop() && 'serviceWorker' in navigator) {
  // True when this page loaded under an existing worker — i.e. a worker
  // activating mid-session is a genuine new release, not the first install.
  const hadController = !!navigator.serviceWorker.controller

  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type !== 'unstream:update' || !hadController) return
    // Hidden tabs can reload invisibly; visible ones ask the user first
    // (a reload would clear in-memory download tracking).
    if (document.visibilityState === 'hidden') {
      window.location.reload()
    } else {
      window.dispatchEvent(new CustomEvent('unstream:update'))
    }
  })

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}
