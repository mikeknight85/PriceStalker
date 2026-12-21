import { Router, Response } from 'express';
import { AuthRequest } from '../../middleware/auth';
import { priceSourceSettingsService } from '../../services/domain/system/settings/price-sources';
import { asyncHandler } from '../../utils/system/route-helpers';

// Mounted under /api/admin/price-sources, behind auth + admin middleware.
const router = Router();

// GET /api/admin/price-sources -- the registered sources and whether each has
// a key. Never the key itself (issue #352).
router.get('/', asyncHandler(async (_req: AuthRequest, res: Response) => {
  res.json(await priceSourceSettingsService.list());
}, 'Admin | Price Sources', 'Admin', 'Failed to fetch price sources'));

// PUT /api/admin/price-sources/:id -- { api_key }: undefined keeps the stored
// key, null or '' removes it, a string replaces it. Answers like GET.
router.put('/:id', asyncHandler(async (req: AuthRequest, res: Response) => {
  const body = (req.body ?? {}) as { api_key?: unknown };
  res.json(await priceSourceSettingsService.setApiKey(req.params.id, body.api_key, req.userId!));
}, 'Admin | Price Source Key', 'Admin', 'Failed to update the price source key'));

export default router;
