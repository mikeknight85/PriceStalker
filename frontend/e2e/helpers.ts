import type { Page } from '@playwright/test';

export interface TestUser {
  id: number;
  email: string;
  name: string;
  currency: string;
  locale: string | null;
  is_admin: boolean;
  categories: string[];
}

export const authenticatedUser: TestUser = {
  id: 1,
  email: 'acceptance@example.test',
  name: 'Acceptance User',
  currency: 'USD',
  locale: 'en-US',
  is_admin: false,
  categories: [],
};

export const adminUser: TestUser = {
  ...authenticatedUser,
  is_admin: true,
};

export interface SeedAuthOptions {
  /**
   * Keep true (the default) for tests that do not exercise the particle
   * toggle itself, so background particle animations stay off regardless of
   * context reduced-motion settings.
   */
  disableParticles?: boolean;
  token?: string;
}

/**
 * Seed localStorage auth state (and disable background particles by default)
 * before the page loads.
 */
export async function seedAuth(
  page: Page,
  user: TestUser = authenticatedUser,
  { disableParticles = true, token = 'acceptance-token' }: SeedAuthOptions = {},
): Promise<void> {
  await page.addInitScript(
    ({ user: u, disableParticles: dp, token: t }) => {
      localStorage.setItem('token', t);
      localStorage.setItem('user', JSON.stringify(u));
      if (dp) {
        localStorage.setItem('background-particles', 'disabled');
      }
    },
    { user, disableParticles, token },
  );
}
