import { Outlet } from "react-router-dom";
import { Navbar } from "../components/Navbar";

export function MainLayout() {
  return (
    <div className="app-shell">
      <Navbar />
      <main className="app-content">
        <Outlet />
      </main>
      <footer className="app-footer">
        <p><span>UGA</span> &middot; A field guide to the worlds you play.</p>
      </footer>
    </div>
  );
}
