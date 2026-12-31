import { createFileRoute, redirect } from '@tanstack/react-router';
/** The address the Scrape Inspector had before it replaced the old debug page (issue #376). */
export const Route = createFileRoute('/_authenticated/admin/inspect')({
  beforeLoad: () => { throw redirect({ to: '/admin/debug', replace: true }); },
});
