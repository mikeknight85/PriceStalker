import { createFileRoute } from '@tanstack/react-router';
import ScrapeInspector from '../../../pages/ScrapeInspector';

export const Route = createFileRoute('/_authenticated/admin/inspect')({
  component: ScrapeInspector,
});
