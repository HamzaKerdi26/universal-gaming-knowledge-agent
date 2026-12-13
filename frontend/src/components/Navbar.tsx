import { NavLink } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";

const navLinkClass = ({ isActive }: { isActive: boolean }) =>
  isActive ? "nav-link nav-link-active" : "nav-link";

export function Navbar() {
  const { user, logout } = useAuth();

  return (
    <header className="navbar">
      <div className="navbar-inner">
        <NavLink to="/" className="navbar-brand">
          <span className="navbar-brand-icon" aria-hidden="true">UGA</span>
          <span className="navbar-brand-copy">
            <strong>Gaming Atlas</strong>
            <small>Universal Gaming Knowledge Agent</small>
          </span>
        </NavLink>
        <nav className="navbar-links" aria-label="Primary navigation">
          <NavLink to="/" className={navLinkClass} end>
            Home
          </NavLink>
          <NavLink to="/games" className={navLinkClass} end>
            Library
          </NavLink>
          <NavLink to="/games/new" className={navLinkClass}>
            Add Game
          </NavLink>
          <NavLink to="/chat" className={navLinkClass}>
            Agent
          </NavLink>
        </nav>
        <div className="navbar-account">
          <span className="navbar-username">{user?.username}</span>
          <button type="button" className="btn btn-secondary" onClick={logout}>
            Sign out
          </button>
        </div>
      </div>
    </header>
  );
}
