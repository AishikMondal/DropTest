import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { OperatorTokenProvider } from "./hooks/useOperatorToken";
import { CreateExperiment } from "./pages/CreateExperiment";
import { ComparisonPage } from "./pages/ComparisonPage";
import { DemoProject } from "./pages/DemoProject";
import { History } from "./pages/History";
import { Landing } from "./pages/Landing";
import { LiveExperiment } from "./pages/LiveExperiment";
import { Overview } from "./pages/Overview";
import { Workspace } from "./pages/Workspace";

export default function App() {
  return (
    <OperatorTokenProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route element={<Layout />}>
            <Route path="/sandbox" element={<Overview />} />
            <Route path="/demo" element={<DemoProject />} />
            <Route path="/compare" element={<ComparisonPage />} />
            <Route path="/create" element={<CreateExperiment />} />
            <Route path="/experiments/:id" element={<LiveExperiment />} />
            <Route path="/history" element={<History />} />
          </Route>
          <Route path="/workspace" element={<Workspace />} />
          <Route path="*" element={<Landing />} />
        </Routes>
      </BrowserRouter>
    </OperatorTokenProvider>
  );
}
