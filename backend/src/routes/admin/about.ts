import { Router, Response } from 'express';
import { AuthRequest } from '../../middleware/auth';
import { asyncHandler } from '../../utils/system/route-helpers';
import { aboutService } from '../../services/domain/system/AboutService';

const router = Router();

/**
 * GET /api/admin/about
 * Returns non-secret build, runtime, database, scraper, and integration status
 * for the Admin -> About diagnostics tab.
 */
router.get('/', asyncHandler(async (_req: AuthRequest, res: Response) => {
  const info = await aboutService.getAboutInfo();
  res.json(info);
}, 'Admin', 'About', 'Failed to fetch system about info'));

export default router;
