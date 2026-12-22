import { useState } from "react";
import { Layout, type PageId } from "./components/Layout";
import { ConsoleProvider, useConsole } from "./context/ConsoleContext";
import { ActivityPage } from "./pages/ActivityPage";
import { ExplorerPage } from "./pages/ExplorerPage";
import { MorningReportPage } from "./pages/MorningReportPage";
import { NightShiftPage } from "./pages/NightShiftPage";
import { OverviewPage } from "./pages/OverviewPage";
import { RefactoringPage } from "./pages/RefactoringPage";
import { ScannerPage } from "./pages/ScannerPage";

export function AppContent() {
  const [activePage, setActivePage] = useState<PageId>("overview");
  const { dataMode } = useConsole();

  return (
    <Layout activePage={activePage} onNavigate={setActivePage}>
      {activePage === "overview" && <OverviewPage onNavigate={setActivePage} />}
      {activePage === "scanner" && <ScannerPage key={dataMode} />}
      {activePage === "explorer" && <ExplorerPage />}
      {activePage === "activity" && <ActivityPage key={dataMode} />}
      {activePage === "refactoring" && <RefactoringPage />}
      {activePage === "night-shift" && <NightShiftPage />}
      {activePage === "morning-report" && <MorningReportPage />}
    </Layout>
  );
}

export default function App() {
  return (
    <ConsoleProvider>
      <AppContent />
    </ConsoleProvider>
  );
}
