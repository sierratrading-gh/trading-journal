import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { TradesPage } from './pages/TradesPage';
import { TradeDetailPage } from './pages/TradeDetailPage';
import { CalendarPage } from './pages/CalendarPage';
import { CalendarDayPage } from './pages/CalendarDayPage';
import { ReportsPage } from './pages/ReportsPage';
import { AssistantPage } from './pages/AssistantPage';
import { CockpitPage } from './pages/CockpitPage';
import { ReviewLayout } from './pages/review/ReviewLayout';
import { WeeklyReviewPage } from './pages/review/WeeklyReviewPage';
import { LeakRegisterPage } from './pages/review/LeakRegisterPage';
import { SettingsLayout } from './pages/settings/SettingsLayout';
import { PreferencesTab } from './pages/settings/PreferencesTab';
import { AiTab } from './pages/settings/AiTab';
import { JournalingTab } from './pages/settings/JournalingTab';
import { CockpitTab } from './pages/settings/CockpitTab';
import { PlatformsTab } from './pages/settings/PlatformsTab';
import { InstrumentsTab } from './pages/settings/InstrumentsTab';
import { AccountsTab } from './pages/settings/AccountsTab';
import { DataTab } from './pages/settings/DataTab';
import { ReconciliationTab } from './pages/settings/ReconciliationTab';

export function App(): JSX.Element {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to="/trades" replace />} />
        <Route path="/cockpit" element={<CockpitPage />} />
        <Route path="/trades" element={<TradesPage />} />
        <Route path="/trades/:id" element={<TradeDetailPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/calendar/:date" element={<CalendarDayPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/review" element={<ReviewLayout />}>
          <Route index element={<Navigate to="/review/weekly" replace />} />
          <Route path="weekly" element={<WeeklyReviewPage />} />
          <Route path="leaks" element={<LeakRegisterPage />} />
        </Route>
        <Route path="/assistant" element={<AssistantPage />} />
        <Route path="/settings" element={<SettingsLayout />}>
          <Route index element={<Navigate to="/settings/preferences" replace />} />
          <Route path="preferences" element={<PreferencesTab />} />
          <Route path="ai" element={<AiTab />} />
          <Route path="journaling" element={<JournalingTab />} />
          <Route path="cockpit" element={<CockpitTab />} />
          <Route path="platforms" element={<PlatformsTab />} />
          <Route path="instruments" element={<InstrumentsTab />} />
          <Route path="accounts" element={<AccountsTab />} />
          <Route path="data" element={<DataTab />} />
          <Route path="reconcile" element={<ReconciliationTab />} />
        </Route>
        <Route path="*" element={<Navigate to="/trades" replace />} />
      </Route>
    </Routes>
  );
}
