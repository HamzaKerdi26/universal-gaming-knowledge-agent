import { Link } from "react-router-dom";
import { gameService } from "../services/gameService";
import { useAsync } from "../hooks/useAsync";
import { LoadingState } from "../components/LoadingState";
import { ErrorState } from "../components/ErrorState";
import { formatDate } from "../utils/date";

export function DashboardPage() {
  const { data: games, loading, error, reload } = useAsync(
    () => gameService.list(),
    []
  );

  const recentGames = games
    ? [...games]
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
        .slice(0, 5)
    : [];

  return (
    <div className="page dashboard-page">
      <section className="hero dashboard-hero">
        <div className="hero-copy">
          <p className="eyebrow">YOUR GAMING FIELD GUIDE</p>
          <h1>Get to know the worlds you play.</h1>
          <p>
            Explore the game library or ask UGA about mechanics, lore, and
            details from its available gaming knowledge.
          </p>
          <div className="hero-actions">
            <Link to="/games" className="btn btn-primary">
              Explore the library
            </Link>
            <Link to="/chat" className="btn btn-secondary hero-secondary-cta">
              Ask the agent
            </Link>
          </div>
        </div>
        <div className="hero-aside" aria-hidden="true">
          <div className="atlas-emblem">
            <span className="atlas-emblem-ring atlas-emblem-ring-outer" />
            <span className="atlas-emblem-ring atlas-emblem-ring-inner" />
            <span className="atlas-emblem-mark">UGA</span>
          </div>
          <span className="atlas-coordinate">FIELD NOTES&nbsp; / &nbsp;01</span>
        </div>
      </section>

      {loading && <LoadingState label="Loading dashboard..." />}
      {error && <ErrorState message={error} onRetry={reload} />}

      {!loading && !error && (
        <>
          <section className="stats-row">
            <div className="stat-card">
              <span className="stat-kicker">LIBRARY</span>
              <span className="stat-value">{games?.length ?? 0}</span>
              <span className="stat-label">games tracked</span>
            </div>
          </section>

          <section className="dashboard-section">
            <div className="section-header">
              <h2>Recently added</h2>
              <Link to="/games" className="link">
                View all
              </Link>
            </div>

            {recentGames.length === 0 ? (
              <p className="muted">No games have been added yet.</p>
            ) : (
              <ul className="recent-list">
                {recentGames.map((game) => (
                  <li key={game.id}>
                    <Link to={`/games/${game.id}`} className="recent-item">
                      <span className="recent-item-title">{game.title}</span>
                      <span className="recent-item-meta">
                        Added {formatDate(game.createdAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
