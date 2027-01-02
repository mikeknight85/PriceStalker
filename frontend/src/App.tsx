import { RouterProvider } from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './features/auth';
import { ToastProvider } from './context/ToastContext';
import { ThemeProvider } from './context/ThemeContext';
import { LayoutProvider } from './context/LayoutContext';
import { router } from './router';
import { queryClient } from './api/queryClient';

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <LayoutProvider>
          <AuthProvider>
            <AppRouter />
          </AuthProvider>
        </LayoutProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function AppRouter() {
  const auth = useAuth();
  return (
    <ToastProvider resetKey={auth.user?.id ?? null}>
      <RouterProvider router={router} context={{ auth, queryClient }} />
    </ToastProvider>
  );
}
