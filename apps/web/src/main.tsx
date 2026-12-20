import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './theme/index.css';
import i18n, { findUntranslatedCodes } from './i18n';
import { App } from './App';
import { SettingsProvider } from './state/SettingsContext';
import { PrivacyProvider } from './state/PrivacyContext';
import { AccountScopeProvider } from './state/AccountScopeContext';
import { ToastProvider } from './state/ToastContext';
import { TourProvider } from './tour/TourContext';

// Touch i18n so the singleton initializes before first render.
void i18n;

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1, staleTime: 5_000 } },
});

if (import.meta.env.DEV) {
  const missing = findUntranslatedCodes();
  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.warn('[i18n] Backend codes missing an English string:', missing);
  }
}

const rootEl = document.getElementById('root');
if (!rootEl) throw new Error('Root element #root not found');

ReactDOM.createRoot(rootEl).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <SettingsProvider>
        <PrivacyProvider>
          <ToastProvider>
            <BrowserRouter>
              <AccountScopeProvider>
                <TourProvider>
                  <App />
                </TourProvider>
              </AccountScopeProvider>
            </BrowserRouter>
          </ToastProvider>
        </PrivacyProvider>
      </SettingsProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
