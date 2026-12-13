import { useEffect, useState } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AdminPage } from './components/AdminPage';
import { AnalyticsPage } from './components/AnalyticsPage';
import { UnifiedFeedApp } from './components/UnifiedFeedApp';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('dm_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    }
    return 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('dm_theme', theme);
  }, [theme]);

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<UnifiedFeedApp theme={theme} onToggleTheme={toggleTheme} />} />
          <Route
            path="/post/:postId"
            element={<UnifiedFeedApp theme={theme} onToggleTheme={toggleTheme} />}
          />
          <Route
            path="/adminlogin"
            element={<AdminPage theme={theme} onToggleTheme={toggleTheme} />}
          />
          <Route
            path="/analytics"
            element={<AnalyticsPage theme={theme} onToggleTheme={toggleTheme} />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
